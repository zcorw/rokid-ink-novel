import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareAgent } from './prepare-agent.mjs';
import { checkAgentEntry } from './check-agent-entry.mjs';
import { checkAgentPackage } from './check-agent-package.mjs';

const REQUIRED_MEMBERS = [
  'app.json',
  'AGENTS.md',
  'pages/index/index.ink',
  'components/reader-card/index.ink',
  'generated/config.js',
  'lib/ink-pager.js',
  'lib/head-pointer.js',
  'lib/dochub-sdk.js',
  'lib/agent-layout.js',
  'lib/viewport-settings.js',
  'lib/novel-reader-model.js',
  'lib/novel-data-source.js',
  'lib/reading-history.js',
  'lib/dochub-client.js',
  'lib/novel-experience.js',
  'lib/novel-grid-pointer.js',
  'lib/sentence-split.js',
];

export async function buildAgent({
  configFile = 'agent.config.local.json',
  overrideConfig = null,
  artifact = 'dist/rokid-ink-novel-agent.aix',
} = {}) {
  const preparation = await prepareAgent({ configFile, overrideConfig });
  const cli = resolve('node_modules/@yodaos-pkg/aix-cli/dist/cli.js');
  function run(args, capture = false) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' });
    if (result.error || result.status !== 0) {
      throw result.error || new Error(`AIX ${args[0]} failed: ${result.stderr || result.status}`);
    }
    return result.stdout || '';
  }

  await mkdir('dist', { recursive: true });
  run(['check', 'agent']);
  run(['pack', 'agent', '-o', artifact]);

  const entryCheck = await checkAgentEntry(artifact);
  const packageCheck = await checkAgentPackage(artifact);
  const definition = JSON.parse(run(['show', artifact, '--compact'], true));
  const contents = run(['list', artifact], true);

  for (const member of REQUIRED_MEMBERS) {
    if (!contents.includes(member)) throw new Error(`Required Agent member missing: ${member}`);
  }
  if (/\.epub\b|\.txt\b|\.sqlite3?\b|\.jsonl\b|wrangler\.local|\.env\b/i.test(contents)) {
    throw new Error('Unrelated private or book file detected inside Agent archive');
  }

  await writeFile('dist/agent-definition.json', JSON.stringify(definition, null, 2) + '\n');
  await writeFile('dist/package-contents.txt', contents);
  const bytes = await readFile(artifact);
  const report = {
    ...preparation,
    entryCheck,
    packageCheck,
    artifact,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    checks: {
      officialStaticCheck: 'passed',
      officialPack: 'passed',
      immersiveEntry: 'passed',
      requiredMembers: 'passed',
      packageConfigAndSecurity: 'passed',
      realHardware: 'pending user testing',
    },
  };
  await writeFile('dist/agent-build-report.json', JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAgent()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
