import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { handleTranslateRequest } from '../src/translate.js';

function makeSqliteEnv({ geminiKey = 'gm-secret', model = 'gemini-flash-latest' } = {}) {
  const db = new DatabaseSync(':memory:');
  const initPromise = readFile(new URL('../migrations/novel-v2-translate.sql', import.meta.url), 'utf8')
    .then((sql) => db.exec(sql));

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
    assert.equal(j1.translation, '那是一个漆黑的夜晚。\n他停下了脚步。');
    assert.equal(upstreamCalls.length, 1);
    assert.match(upstreamCalls[0].url, /models\/gemini-flash-latest:generateContent$/);
    assert.equal(upstreamCalls[0].headers['x-goog-api-key'], 'gm-secret');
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
