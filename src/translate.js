// Sentence translation route (`POST /novel/translate`) powered by Gemini Flash + D1 cache.
import { COMMON_CORS_HEADERS, jsonResponse, requireApiKey } from './auth.js';

export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest';
const MODEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SENTENCES = 12;
const MAX_TOTAL_CHARS = 1500;
const MAX_CONTEXT_CHARS = 240;
const DEFAULT_SYNC_WAIT_MS = 2800;
const DEFAULT_POLL_AFTER_MS = 800;
const JOB_TTL_MS = 3600_000;
const JOB_RUNNING_TIMEOUT_MS = 60_000;
const JOB_ID_PATTERN = /^[a-f0-9-]{8,64}$/i;
const VALID_THINKING_LEVELS = new Set(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);
const thinkingModeByModel = new Map();

export function resetThinkingModeCache() {
  thinkingModeByModel.clear();
}

function buildThinkingCandidates(model, env) {
  const configured = typeof env?.GEMINI_THINKING_LEVEL === 'string'
    ? env.GEMINI_THINKING_LEVEL.trim().toUpperCase()
    : '';
  if (configured === 'OFF' || configured === 'NONE') {
    return [{ mode: 'none', config: null }];
  }

  const cached = thinkingModeByModel.get(model);
  if (cached) return [cached];

  if (VALID_THINKING_LEVELS.has(configured)) {
    return [
      { mode: `level:${configured}`, config: { thinkingLevel: configured } },
      { mode: 'budget:0', config: { thinkingBudget: 0 } },
      { mode: 'none', config: null },
    ];
  }
  if (/^gemini-3/i.test(model)) {
    return [
      { mode: 'level:MINIMAL', config: { thinkingLevel: 'MINIMAL' } },
      { mode: 'budget:0', config: { thinkingBudget: 0 } },
      { mode: 'level:LOW', config: { thinkingLevel: 'LOW' } },
      { mode: 'none', config: null },
    ];
  }
  if (/^gemini-(?:2\.5|flash)/i.test(model)) {
    return [
      { mode: 'budget:0', config: { thinkingBudget: 0 } },
      { mode: 'level:MINIMAL', config: { thinkingLevel: 'MINIMAL' } },
      { mode: 'level:LOW', config: { thinkingLevel: 'LOW' } },
      { mode: 'none', config: null },
    ];
  }
  return [{ mode: 'none', config: null }];
}

function payloadWithThinkingConfig(basePayload, thinkingConfig) {
  if (!thinkingConfig) return basePayload;
  return {
    ...basePayload,
    generationConfig: {
      ...basePayload.generationConfig,
      thinkingConfig,
    },
  };
}

async function callGemini(endpoint, geminiKey, basePayload, model, env, fetchImpl) {
  const candidates = buildThinkingCandidates(model, env);
  let lastRes = null;
  let usedMode = 'none';

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    usedMode = candidate.mode;
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': geminiKey,
      },
      body: JSON.stringify(payloadWithThinkingConfig(basePayload, candidate.config)),
    });
    lastRes = res;

    if (res.ok) {
      thinkingModeByModel.set(model, candidate);
      return { res, thinkingMode: candidate.mode };
    }
    // Only fall back on 400 when a thinkingConfig option was sent and more candidates remain.
    if (res.status !== 400 || !candidate.config || i === candidates.length - 1) {
      return { res, thinkingMode: candidate.mode };
    }
  }

  return { res: lastRes, thinkingMode: usedMode };
}

const SYSTEM_PROMPT = [
  '你是一名专业文学翻译与语言学习助手，为智能眼镜小屏阅读提供自然简洁的简体中文译文、汉字注音与极简文法要点。',
  '规则：',
  '1. 只翻译和解析 <target> 标签内的句子；<context> 仅用于判断省略的主语、人称与语境，严禁翻译或解析 <context>。',
  '2. 严禁使用 Markdown（不要 **、#、代码块或客套话），严格按以下纯文本结构输出：',
  '   - 先直接输出译文：严格与 <target> 的行数一一对应（<target> 有几行就只输出几行，严禁合并、拆分、加序号或重复原文，不要加“【译文】”标题）。',
  '   - 若 <target> 含日文汉字，空一行后输出“【注音】”，下一行列出 <target> 中出现的汉字词及平假名读音，格式为“詞(かな)”，词间用空格分隔，不重复（无日文汉字则省略此节）。',
  '   - 空一行后输出“【文法】”，仅提炼 1～3 条最关键的句型或表达（单句 1～2 条，多句最多 3 条），格式为“・要点：极简解释”，每条不超过 22 个汉字，直说含义与语气，不写冗长词法推导。',
  '3. 全文追求精炼，便于眼镜小屏 1～2 页内读完。',
].join('\n');

export function formatInterleavedTranslation(sentences, rawOutput) {
  const normalized = String(rawOutput || '').replace(/\r\n/g, '\n').trim();
  if (!normalized || !Array.isArray(sentences) || !sentences.length) return normalized;

  const sectionMatch = normalized.match(/(?:^|\n)(【(?:注音|文法|语法)】[\s\S]*)$/);
  const translationPart = (sectionMatch
    ? normalized.slice(0, sectionMatch.index)
    : normalized
  ).trim();
  const notesPart = sectionMatch ? sectionMatch[1].trim() : '';

  const transLines = translationPart
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && line !== '【译文】');

  let interleaved;
  if (sentences.length === 1 && transLines.length >= 1) {
    interleaved = `${sentences[0]}\n${transLines.join('\n')}`;
  } else if (transLines.length === sentences.length) {
    interleaved = sentences
      .map((src, i) => `${src}\n${transLines[i]}`)
      .join('\n\n');
  } else if (transLines.length > 0) {
    interleaved = `${sentences.join('\n')}\n\n${transLines.join('\n')}`;
  } else {
    interleaved = sentences.join('\n');
  }

  return notesPart ? `${interleaved}\n\n${notesPart}` : interleaved;
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function buildUserPrompt(sentences, contextBefore, targetLang) {
  const parts = [];
  if (contextBefore) {
    parts.push(`<context>\n${contextBefore}\n</context>`);
  }
  parts.push(`<target_lang>${targetLang}</target_lang>`);
  parts.push(`<target>\n${sentences.join('\n')}\n</target>`);
  return parts.join('\n\n');
}

function extractGeminiText(payload) {
  const candidates = payload?.candidates;
  if (!Array.isArray(candidates) || !candidates.length) return '';
  const parts = candidates[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .filter((p) => typeof p?.text === 'string' && !p?.thought)
    .map((p) => p.text)
    .join('')
    .trim();
}

function corsPreflightResponse(allowMethods) {
  return new Response(null, {
    status: 204,
    headers: {
      ...COMMON_CORS_HEADERS,
      Allow: allowMethods,
      'Access-Control-Allow-Methods': allowMethods,
      'Access-Control-Allow-Headers': 'X-Api-Key, Content-Type, Accept',
      'Access-Control-Max-Age': '86400',
    },
  });
}

async function executeGeminiTranslation({
  endpoint,
  geminiKey,
  geminiPayload,
  rawModel,
  targetLang,
  sentences,
  sourceText,
  cacheKey,
  env,
  fetchImpl,
  db,
  ctx,
  jobId = null,
}) {
  let upstreamRes;
  let thinkingMode = 'none';
  try {
    const called = await callGemini(endpoint, geminiKey, geminiPayload, rawModel, env, fetchImpl);
    upstreamRes = called.res;
    thinkingMode = called.thinkingMode;
  } catch {
    const err = { ok: false, status: 502, code: 'TRANSLATE_UPSTREAM_FAILED', message: 'Unable to reach Gemini API.' };
    if (jobId && db && typeof db.prepare === 'function') {
      await db.prepare(
        'UPDATE translation_jobs SET status = ?, error_code = ?, error_message = ?, error_status = ?, updated_at = ? WHERE job_id = ?',
      ).bind('error', err.code, err.message, err.status, Date.now(), jobId).run().catch(() => {});
    }
    return err;
  }

  let errorResult = null;
  if (upstreamRes.status === 429) {
    errorResult = { ok: false, status: 429, code: 'RATE_LIMITED', message: 'Translation rate limit exceeded, please retry shortly.' };
  } else if (upstreamRes.status === 401 || upstreamRes.status === 403) {
    errorResult = { ok: false, status: 502, code: 'GEMINI_AUTH_FAILED', message: 'Gemini API key was rejected.' };
  } else if (upstreamRes.status === 404) {
    errorResult = { ok: false, status: 502, code: 'GEMINI_MODEL_NOT_FOUND', message: `Gemini model "${rawModel}" was not found (404).` };
  } else if (!upstreamRes.ok) {
    errorResult = { ok: false, status: 502, code: 'TRANSLATE_UPSTREAM_FAILED', message: `Gemini API failed (${upstreamRes.status}).` };
  }

  let data = null;
  if (!errorResult) {
    try {
      data = await upstreamRes.json();
    } catch {
      errorResult = { ok: false, status: 502, code: 'INVALID_UPSTREAM_RESPONSE', message: 'Gemini returned invalid JSON.' };
    }
  }

  const rawTranslation = errorResult ? '' : extractGeminiText(data);
  if (!errorResult && !rawTranslation) {
    errorResult = { ok: false, status: 502, code: 'EMPTY_TRANSLATION', message: 'Gemini returned empty translation output.' };
  }

  if (errorResult) {
    if (jobId && db && typeof db.prepare === 'function') {
      await db.prepare(
        'UPDATE translation_jobs SET status = ?, error_code = ?, error_message = ?, error_status = ?, updated_at = ? WHERE job_id = ?',
      ).bind('error', errorResult.code, errorResult.message, errorResult.status, Date.now(), jobId).run().catch(() => {});
    }
    return errorResult;
  }

  const translation = formatInterleavedTranslation(sentences, rawTranslation);
  const nowMs = Date.now();

  if (db && typeof db.prepare === 'function') {
    const persistWork = (async () => {
      if (jobId) {
        await db.prepare(
          'UPDATE translation_jobs SET status = ?, translation = ?, thinking_mode = ?, updated_at = ? WHERE job_id = ?',
        ).bind('done', translation, thinkingMode, nowMs, jobId).run();
      }
      await db.prepare(
        'INSERT OR REPLACE INTO translation_cache (cache_key, model, target_lang, source_text, translation, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(cacheKey, rawModel, targetLang, sourceText, translation, nowMs).run();
      if (jobId) {
        await db.prepare('DELETE FROM translation_jobs WHERE created_at < ?')
          .bind(nowMs - JOB_TTL_MS)
          .run();
      }
    })().catch(() => {
      // Ignore best-effort persistence errors so callers still receive the translation.
    });

    if (jobId) {
      await persistWork;
    } else if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(persistWork);
    } else {
      await persistWork;
    }
  }

  return {
    ok: true,
    payload: {
      ...(jobId ? { job_id: jobId, status: 'done' } : {}),
      translation,
      model: rawModel,
      target_lang: targetLang,
      sentence_count: sentences.length,
      thinking_mode: thinkingMode,
      cached: false,
    },
  };
}

async function handleTranslateJobPoll(request, env, jobId) {
  if (request.method === 'OPTIONS') return corsPreflightResponse('GET, OPTIONS');
  if (request.method !== 'GET') {
    return jsonResponse(
      { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } },
      405,
      { Allow: 'GET, OPTIONS' },
    );
  }

  const authError = requireApiKey(request, env);
  if (authError) return authError;

  if (!JOB_ID_PATTERN.test(jobId)) {
    return jsonResponse({ error: { code: 'INVALID_JOB_ID', message: 'Invalid translation job ID.' } }, 400);
  }

  const db = env?.NOVEL_DB;
  if (!db || typeof db.prepare !== 'function') {
    return jsonResponse({ error: { code: 'JOB_NOT_FOUND', message: 'Translation job storage unavailable.' } }, 404);
  }

  let row = null;
  try {
    row = await db.prepare(
      'SELECT job_id, status, model, target_lang, sentence_count, translation, thinking_mode, error_code, error_message, error_status, created_at FROM translation_jobs WHERE job_id = ? LIMIT 1',
    ).bind(jobId).first();
  } catch {
    return jsonResponse({ error: { code: 'JOB_NOT_FOUND', message: 'Translation job not found.' } }, 404);
  }

  if (!row) {
    return jsonResponse({ error: { code: 'JOB_NOT_FOUND', message: 'Translation job not found.' } }, 404);
  }

  if (row.status === 'done' && typeof row.translation === 'string' && row.translation.length > 0) {
    return jsonResponse({
      job_id: row.job_id,
      status: 'done',
      translation: row.translation,
      model: row.model,
      target_lang: row.target_lang,
      sentence_count: row.sentence_count,
      thinking_mode: row.thinking_mode || 'none',
      cached: false,
    });
  }

  if (row.status === 'error') {
    return jsonResponse(
      {
        error: {
          code: row.error_code || 'TRANSLATE_UPSTREAM_FAILED',
          message: row.error_message || 'Translation failed.',
        },
      },
      Number.isInteger(row.error_status) ? row.error_status : 502,
    );
  }

  if (Date.now() - Number(row.created_at || 0) > JOB_RUNNING_TIMEOUT_MS) {
    return jsonResponse(
      { error: { code: 'TRANSLATE_UPSTREAM_FAILED', message: 'Translation job timed out.' } },
      502,
    );
  }

  return jsonResponse({
    job_id: row.job_id,
    status: 'running',
    poll_after_ms: DEFAULT_POLL_AFTER_MS,
    model: row.model,
    target_lang: row.target_lang,
    sentence_count: row.sentence_count,
  }, 202);
}

export async function handleTranslateRequest(
  request,
  env,
  { fetchImpl = globalThis.fetch, ctx = null, syncWaitMs = DEFAULT_SYNC_WAIT_MS } = {},
) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/novel/translate/jobs/')) {
    const jobId = decodeURIComponent(url.pathname.slice('/novel/translate/jobs/'.length));
    return handleTranslateJobPoll(request, env, jobId);
  }
  if (url.pathname !== '/novel/translate') return null;

  if (request.method === 'OPTIONS') return corsPreflightResponse('POST, OPTIONS');

  if (request.method !== 'POST') {
    return jsonResponse(
      { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST.' } },
      405,
      { Allow: 'POST, OPTIONS' },
    );
  }

  const authError = requireApiKey(request, env);
  if (authError) return authError;

  const geminiKey = typeof env?.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  if (!geminiKey) {
    return jsonResponse(
      { error: { code: 'TRANSLATE_NOT_CONFIGURED', message: 'Gemini API key is not configured on this Worker.' } },
      503,
    );
  }

  const rawModel = typeof env?.GEMINI_MODEL === 'string' && env.GEMINI_MODEL.trim()
    ? env.GEMINI_MODEL.trim()
    : DEFAULT_GEMINI_MODEL;
  if (!MODEL_PATTERN.test(rawModel)) {
    return jsonResponse(
      { error: { code: 'INVALID_MODEL', message: 'Configured GEMINI_MODEL is invalid.' } },
      500,
    );
  }

  let rawBytes;
  try {
    rawBytes = new Uint8Array(await request.arrayBuffer());
  } catch {
    return jsonResponse({ error: { code: 'INVALID_BODY', message: 'Unable to read request body.' } }, 400);
  }
  if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_BODY_BYTES) {
    return jsonResponse({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body must be 1 B – 16 KB.' } }, 413);
  }

  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBytes));
  } catch {
    return jsonResponse({ error: { code: 'INVALID_JSON', message: 'Request body must be valid UTF-8 JSON.' } }, 400);
  }

  const rawSentences = Array.isArray(body?.sentences)
    ? body.sentences
    : (typeof body?.text === 'string' ? [body.text] : null);
  if (!rawSentences || !rawSentences.length || rawSentences.length > MAX_SENTENCES) {
    return jsonResponse(
      { error: { code: 'INVALID_SENTENCES', message: `Provide 1–${MAX_SENTENCES} non-empty sentences.` } },
      400,
    );
  }

  const sentences = [];
  let totalChars = 0;
  for (const item of rawSentences) {
    if (typeof item !== 'string') {
      return jsonResponse({ error: { code: 'INVALID_SENTENCES', message: 'Each sentence must be a string.' } }, 400);
    }
    const trimmed = item.trim();
    if (!trimmed) {
      return jsonResponse({ error: { code: 'INVALID_SENTENCES', message: 'Sentences must be non-empty.' } }, 400);
    }
    totalChars += trimmed.length;
    if (totalChars > MAX_TOTAL_CHARS) {
      return jsonResponse(
        { error: { code: 'TEXT_TOO_LONG', message: `Total text exceeds ${MAX_TOTAL_CHARS} characters.` } },
        400,
      );
    }
    sentences.push(trimmed);
  }

  const contextBefore = typeof body?.contextBefore === 'string'
    ? body.contextBefore.trim().slice(-MAX_CONTEXT_CHARS)
    : '';
  const targetLang = typeof body?.targetLang === 'string' && /^[a-zA-Z0-9-]{2,16}$/.test(body.targetLang.trim())
    ? body.targetLang.trim()
    : 'zh-CN';

  const sourceText = sentences.join('\n');
  const cacheKey = await sha256Hex(JSON.stringify({ v: 4, model: rawModel, targetLang, sentences, contextBefore }));

  // Best-effort D1 cache read
  const db = env?.NOVEL_DB;
  if (db && typeof db.prepare === 'function') {
    try {
      const hit = await db.prepare('SELECT translation FROM translation_cache WHERE cache_key = ? LIMIT 1')
        .bind(cacheKey)
        .first();
      if (hit && typeof hit.translation === 'string' && hit.translation.length > 0) {
        return jsonResponse({
          translation: hit.translation,
          model: rawModel,
          target_lang: targetLang,
          sentence_count: sentences.length,
          cached: true,
        });
      }
    } catch {
      // Cache table missing or transient D1 issue must not block live translation.
    }
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(rawModel)}:generateContent`;
  const geminiPayload = {
    systemInstruction: {
      parts: [{ text: SYSTEM_PROMPT }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: buildUserPrompt(sentences, contextBefore, targetLang) }],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 1024,
    },
  };

  const asyncFallback = Boolean(body?.asyncFallback);
  const canAsyncFallback = asyncFallback && db && typeof db.prepare === 'function' && Number.isFinite(syncWaitMs) && syncWaitMs > 0;
  let jobId = null;

  if (canAsyncFallback) {
    const candidateId = typeof crypto?.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}`;
    const nowMs = Date.now();
    try {
      await db.prepare(
        'INSERT INTO translation_jobs (job_id, status, model, target_lang, sentence_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(candidateId, 'running', rawModel, targetLang, sentences.length, nowMs, nowMs).run();
      jobId = candidateId;
    } catch {
      // If translation_jobs table is not migrated yet, fall back to synchronous response cleanly.
      jobId = null;
    }
  }

  const workPromise = executeGeminiTranslation({
    endpoint,
    geminiKey,
    geminiPayload,
    rawModel,
    targetLang,
    sentences,
    sourceText,
    cacheKey,
    env,
    fetchImpl,
    db,
    ctx,
    jobId,
  });

  if (jobId) {
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(workPromise);
    }
    let syncTimer;
    try {
      const outcome = await Promise.race([
        workPromise.then((res) => ({ done: true, res })),
        new Promise((resolve) => {
          syncTimer = setTimeout(() => resolve({ done: false }), syncWaitMs);
        }),
      ]);
      if (!outcome.done) {
        return jsonResponse({
          job_id: jobId,
          status: 'running',
          poll_after_ms: DEFAULT_POLL_AFTER_MS,
          model: rawModel,
          target_lang: targetLang,
          sentence_count: sentences.length,
        }, 202);
      }
      if (!outcome.res.ok) {
        return jsonResponse(
          { error: { code: outcome.res.code, message: outcome.res.message } },
          outcome.res.status,
        );
      }
      return jsonResponse(outcome.res.payload);
    } finally {
      if (syncTimer !== undefined) clearTimeout(syncTimer);
    }
  }

  const result = await workPromise;
  if (!result.ok) {
    return jsonResponse(
      { error: { code: result.code, message: result.message } },
      result.status,
    );
  }
  return jsonResponse(result.payload);
}
