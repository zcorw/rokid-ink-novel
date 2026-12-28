import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { buildAgent, defaultArtifactPath, formatBuildTimestamp } from '../scripts/build-agent.mjs';
import { checkAgentPackage, parseStaticDefault } from '../scripts/check-agent-package.mjs';

test('index.ink keeps ink:for inside <page> and reader-card contains zero ink:for', async () => {
  const indexInk = await readFile(new URL('../agent/pages/index/index.ink', import.meta.url), 'utf8');
  const cardInk = await readFile(new URL('../agent/components/reader-card/index.ink', import.meta.url), 'utf8');
  assert.match(indexInk, /<page>[\s\S]*ink:for=[\s\S]*<\/page>/);
  assert.doesNotMatch(cardInk, /ink:for=/, 'Rokid hardware constraint: ink:for must not live inside custom child components');
  assert.match(indexInk, /onVoiceWakeup[\s\S]*handleVoiceWakeup\(event\)[\s\S]*preventDefault/, 'onVoiceWakeup must only preventDefault when handled');
});

test('static literal parser rejects JS expressions and builds a verified .aix archive via official aix-cli', async () => {
  assert.throws(() => parseStaticDefault('export default (()=>{return {}})();'));
  const parsed = parseStaticDefault('export default{apiUrl:`https://demo.workers.dev`,apiKey:`k1`,requestTimeoutMs:1e4};');
  assert.equal(parsed.apiUrl, 'https://demo.workers.dev');
  assert.equal(parsed.apiKey, 'k1');

  const fixedDate = new Date(2026, 11, 28, 20, 18, 45);
  assert.equal(formatBuildTimestamp(fixedDate), '20261228-201845');
  assert.equal(defaultArtifactPath(fixedDate), 'dist/rokid-ink-novel-agent-20261228-201845.aix');

  let builtArtifact = '';
  try {
    const report = await buildAgent({
      overrideConfig: {
        apiUrl: 'https://novel-fixture.account.workers.dev',
        apiKey: 'fixture-static-key-2026',
        dochubProjectKey: 'rokid-ink-novel',
        requestTimeoutMs: 10000,
      },
      now: fixedDate,
    });
    builtArtifact = report.artifact;
    assert.equal(report.artifact, 'dist/rokid-ink-novel-agent-20261228-201845.aix');
    assert.equal(report.buildTimestamp, '20261228-201845');
    assert.equal(report.entryCheck.status, 'passed');
    assert.equal(report.entryCheck.entryPagePath, 'pages/index/index');
    assert.deepEqual(report.entryCheck.permissions, ['INTERNET']);
    assert.equal(report.packageCheck.status, 'passed');
    assert.equal(report.packageCheck.apiKeyConfigured, true);
    assert(report.bytes > 1000);
  } finally {
    if (builtArtifact) await rm(builtArtifact, { force: true });
  }
});

test('checkAgentPackage rejects placeholder apiUrl or placeholder apiKey', async () => {
  const enc = new TextEncoder();
  const mock = (cfg) => ({
    readArchive: async () => ({
      bytes: 100,
      read_file: () => enc.encode(`export default ${JSON.stringify(cfg)};`),
      free() {},
    }),
  });
  await assert.rejects(checkAgentPackage('x.aix', mock({ apiUrl: 'https://example.com', apiKey: 'abc' })), /placeholder/i);
  await assert.rejects(checkAgentPackage('x.aix', mock({ apiUrl: 'https://novel.workers.dev', apiKey: 'YOUR_STATIC_API_KEY' })), /apiKey/i);
});
