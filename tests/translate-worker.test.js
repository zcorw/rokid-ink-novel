import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { formatInterleavedTranslation, handleTranslateRequest, resetThinkingModeCache } from '../src/translate.js';

function makeSqliteEnv({ geminiKey = 'gm-secret', model = 'gemini-flash-latest' } = {}) {
  const db = new DatabaseSync(':memory:');
  const initPromise = Promise.all([
    readFile(new URL('../migrations/novel-v2-translate.sql', import.meta.url), 'utf8'),
    readFile(new URL('../migrations/novel-v3-translate-jobs.sql', import.meta.url), 'utf8'),
  ]).then(([sqlV2, sqlV3]) => {
    db.exec(sqlV2);
    db.exec(sqlV3);
  });

  const env = {
    NOVEL_API_KEY: 'static-key',
    GEMINI_API_KEY: geminiKey,
    GEMINI_MODEL: model,
    NOVEL_DB: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        return {
          bind(...params) {
            return {
              async first() { return stmt.get(...params) || null; },
              async run() { return stmt.run(...params); },
            };
          },
        };
      },
    },
  };
  return { env, db, ready: initPromise };
}

test('POST /novel/translate enforces X-Api-Key, calls Gemini Flash with context, and caches in D1', async () => {
  resetThinkingModeCache();
  const { env, db, ready } = makeSqliteEnv();
  await ready;

  try {
    // Unauthorized -> 401
    const r401 = await worker.fetch(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['暗い夜だった。'] }),
    }), env);
    assert.equal(r401.status, 401);

    // Missing GEMINI_API_KEY -> 503
    const r503 = await worker.fetch(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['暗い夜だった。'] }),
    }), { ...env, GEMINI_API_KEY: '' });
    assert.equal(r503.status, 503);
    assert.equal((await r503.json()).error.code, 'TRANSLATE_NOT_CONFIGURED');

    // Live call -> calls Gemini Flash and populates D1 cache
    const upstreamCalls = [];
    const mockFetch = async (url, init) => {
      upstreamCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '那是一个漆黑的夜晚。\n他停下了脚步。' }] } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const payload = {
      sentences: ['暗い夜だった。', '彼は足を止めた。'],
      contextBefore: '雨が降り始めた。',
      targetLang: 'zh-CN',
    };

    const r1 = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }), env, { fetchImpl: mockFetch });

    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.cached, false);
    assert.equal(j1.model, 'gemini-flash-latest');
    assert.equal(j1.sentence_count, 2);
    assert.equal(j1.translation, '暗い夜だった。\n那是一个漆黑的夜晚。\n\n彼は足を止めた。\n他停下了脚步。');
    assert.equal(upstreamCalls.length, 1);
    assert.match(upstreamCalls[0].url, /models\/gemini-flash-latest:generateContent$/);
    assert.equal(upstreamCalls[0].headers['x-goog-api-key'], 'gm-secret');
    assert.deepEqual(upstreamCalls[0].body.generationConfig.thinkingConfig, { thinkingBudget: 0 });
    assert.match(upstreamCalls[0].body.systemInstruction.parts[0].text, /【注音】/);
    assert.match(upstreamCalls[0].body.systemInstruction.parts[0].text, /【文法】/);
    assert.match(upstreamCalls[0].body.contents[0].parts[0].text, /雨が降り始めた。/);

    // Identical second request hits D1 cache without calling Gemini again!
    const r2 = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }), env, { fetchImpl: mockFetch });

    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.cached, true);
    assert.equal(j2.translation, j1.translation);
    assert.equal(upstreamCalls.length, 1);

    // 404 model not found returns clear GEMINI_MODEL_NOT_FOUND code
    const r404 = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['別の文です。'] }),
    }), { ...env, GEMINI_MODEL: 'missing-model' }, {
      fetchImpl: async () => new Response(JSON.stringify({ error: { status: 'NOT_FOUND' } }), { status: 404 }),
    });
    assert.equal(r404.status, 502);
    assert.equal((await r404.json()).error.code, 'GEMINI_MODEL_NOT_FOUND');
  } finally {
    db.close();
  }
});

test('POST /novel/translate falls back thinkingConfig on 400 and schedules cache write via ctx.waitUntil', async () => {
  resetThinkingModeCache();
  const { env, db, ready } = makeSqliteEnv({ model: 'gemini-3-flash-preview' });
  await ready;

  try {
    const sentConfigs = [];
    const mockFetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const tc = body.generationConfig?.thinkingConfig || null;
      sentConfigs.push(tc);
      if (tc && tc.thinkingLevel) {
        return new Response(
          JSON.stringify({ error: { message: 'Unknown name "thinkingLevel" at generationConfig.thinkingConfig' } }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '夜色渐深。' }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const waitUntilPromises = [];
    const ctx = { waitUntil(p) { waitUntilPromises.push(p); } };

    const r1 = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['夜が更けた。'] }),
    }), env, { fetchImpl: mockFetch, ctx });

    assert.equal(r1.status, 200);
    assert.equal((await r1.json()).translation, '夜が更けた。\n夜色渐深。');
    assert.deepEqual(sentConfigs, [{ thinkingLevel: 'MINIMAL' }, { thinkingBudget: 0 }]);
    assert.equal(waitUntilPromises.length, 1);
    await Promise.all(waitUntilPromises);

    // Subsequent uncached call reuses cached budget0 mode directly without retrying thinkingLevel
    const r2 = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['風が吹いた。'] }),
    }), env, { fetchImpl: mockFetch, ctx });
    assert.equal(r2.status, 200);
    assert.deepEqual(sentConfigs, [{ thinkingLevel: 'MINIMAL' }, { thinkingBudget: 0 }, { thinkingBudget: 0 }]);
    await Promise.all(waitUntilPromises);

    // gemini-flash-latest starts directly with thinkingBudget: 0 (avoids cold-start probe penalty)
    resetThinkingModeCache();
    const callsFlash = [];
    const rFlash = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['静かな朝だった。'] }),
    }), { ...env, GEMINI_MODEL: 'gemini-flash-latest' }, {
      fetchImpl: async (_url, init) => {
        callsFlash.push(JSON.parse(init.body).generationConfig?.thinkingConfig || null);
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: '那是一个安静的清晨。' }] } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    assert.equal(rFlash.status, 200);
    assert.deepEqual(callsFlash, [{ thinkingBudget: 0 }]);
  } finally {
    db.close();
  }
});

test('formatInterleavedTranslation pairs each source sentence above its translation while preserving furigana and grammar', () => {
  const single = formatInterleavedTranslation(
    ['十月だというのにひどく蒸し暑い。'],
    '明明已是十月，却闷热得厉害。\n\n【注音】\n十月(じゅうがつ) 蒸(む)し暑(あつ)い\n\n【文法】\n・だというのに：明明是……却',
  );
  assert.equal(
    single,
    '十月だというのにひどく蒸し暑い。\n明明已是十月，却闷热得厉害。\n\n【注音】\n十月(じゅうがつ) 蒸(む)し暑(あつ)い\n\n【文法】\n・だというのに：明明是……却',
  );

  const multi = formatInterleavedTranslation(
    ['第一文。', '第二文。'],
    '第一句译文。\n第二句译文。\n\n【注音】\n第一(だいいち)\n\n【文法】\n・测试要点',
  );
  assert.equal(
    multi,
    '第一文。\n第一句译文。\n\n第二文。\n第二句译文。\n\n【注音】\n第一(だいいち)\n\n【文法】\n・测试要点',
  );

  // Fallback when line count differs: still places original sentences above translation block
  const mismatch = formatInterleavedTranslation(
    ['第一文。', '第二文。'],
    '合并后的一行译文。\n\n【文法】\n・要点',
  );
  assert.equal(
    mismatch,
    '第一文。\n第二文。\n\n合并后的一行译文。\n\n【文法】\n・要点',
  );
});

test('POST /novel/translate hybrid asyncFallback returns 200 on fast path and 202 + job polling on slow path', async () => {
  resetThinkingModeCache();
  const { env, db, ready } = makeSqliteEnv();
  await ready;

  try {
    // 1. Fast path (< syncWaitMs): returns 200 immediately without needing to poll
    const fastRes = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['速い文。'], asyncFallback: true }),
    }), env, {
      syncWaitMs: 200,
      fetchImpl: async () => new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '快速的句子。' }] } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    });
    assert.equal(fastRes.status, 200);
    const fastJson = await fastRes.json();
    assert.equal(fastJson.translation, '速い文。\n快速的句子。');

    // 2. Slow path (> syncWaitMs): returns 202 + job_id, then GET /novel/translate/jobs/:id returns 202 -> 200
    let resolveSlowGemini;
    const slowGeminiPromise = new Promise((resolve) => { resolveSlowGemini = resolve; });
    const waitUntilPromises = [];
    const ctx = { waitUntil(p) { waitUntilPromises.push(p); } };

    const slowRes = await handleTranslateRequest(new Request('https://worker.test/novel/translate', {
      method: 'POST',
      headers: { 'X-Api-Key': 'static-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ sentences: ['長い文です。'], asyncFallback: true }),
    }), env, {
      ctx,
      syncWaitMs: 25,
      fetchImpl: async () => slowGeminiPromise,
    });
    assert.equal(slowRes.status, 202);
    const accepted = await slowRes.json();
    assert.equal(accepted.status, 'running');
    assert.ok(accepted.job_id);
    assert.equal(waitUntilPromises.length, 1);

    // Poll while still running -> 202
    const pollRunning = await worker.fetch(new Request(`https://worker.test/novel/translate/jobs/${accepted.job_id}`, {
      method: 'GET',
      headers: { 'X-Api-Key': 'static-key' },
    }), env, ctx);
    assert.equal(pollRunning.status, 202);
    assert.equal((await pollRunning.json()).status, 'running');

    // Complete background Gemini request
    resolveSlowGemini(new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: '这是一个较长的句子。' }] } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    await Promise.all(waitUntilPromises);

    // Poll after completion -> 200 with interleaved translation
    const pollDone = await worker.fetch(new Request(`https://worker.test/novel/translate/jobs/${accepted.job_id}`, {
      method: 'GET',
      headers: { 'X-Api-Key': 'static-key' },
    }), env, ctx);
    assert.equal(pollDone.status, 200);
    const doneJson = await pollDone.json();
    assert.equal(doneJson.status, 'done');
    assert.equal(doneJson.translation, '長い文です。\n这是一个较长的句子。');

    // Unknown job ID -> 404 JOB_NOT_FOUND
    const pollMissing = await worker.fetch(new Request('https://worker.test/novel/translate/jobs/00000000-0000-4000-8000-000000000000', {
      method: 'GET',
      headers: { 'X-Api-Key': 'static-key' },
    }), env, ctx);
    assert.equal(pollMissing.status, 404);
    assert.equal((await pollMissing.json()).error.code, 'JOB_NOT_FOUND');
  } finally {
    db.close();
  }
});
