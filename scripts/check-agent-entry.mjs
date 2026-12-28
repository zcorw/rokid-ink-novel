import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * Inspect packaged dispatch metadata using the WASM reader bundled in @yodaos-pkg/aix-cli.
 */
export async function checkAgentEntry(artifactPath = 'dist/rokid-ink-novel-agent.aix') {
  const absolutePath = resolve(artifactPath);
  const cliDirectory = dirname(require.resolve('@yodaos-pkg/aix-cli/package.json'));
  const { AixReaderWasm } = require(join(cliDirectory, 'dist', 'pkg', 'aix_web.js'));
  const reader = new AixReaderWasm(new Uint8Array(await readFile(absolutePath)));
  try {
    const app = JSON.parse(new TextDecoder().decode(reader.read_file('app.json')));
    const tools = reader.get_tools();
    const pages = reader.get_pages();
    const entry = app.entryPagePath;
    const first = Array.isArray(tools) ? tools[0] : undefined;
    const actual = `entryPagePath=${JSON.stringify(entry)}, firstTool=${JSON.stringify(first?.function?.name)}, target=${JSON.stringify(first?.target)}`;
    if (typeof entry !== 'string' || !entry || !Array.isArray(app.pages) || !app.pages.includes(entry)) {
      throw new Error(`Packaged Agent must explicitly declare a valid immersive entry page; ${actual}`);
    }
    if (!Array.isArray(pages) || !pages.some((page) => page.name === entry)) {
      throw new Error(`Packaged entry page could not be resolved by the official AIX reader; ${actual}`);
    }
    if (!first || first.function?.name !== entry || first.target !== '_blank') {
      throw new Error(`Packaged default tool must open the declared entry with target _blank; ${actual}`);
    }
    if (!Array.isArray(app.permissions) || !app.permissions.includes('INTERNET') || app.permissions.includes('RECORD_AUDIO')) {
      throw new Error(`Unexpected permissions in app.json: ${JSON.stringify(app.permissions)}`);
    }
    return {
      status: 'passed',
      artifact: artifactPath,
      parser: '@yodaos-pkg/aix-cli bundled AixReaderWasm',
      entryPagePath: entry,
      defaultTool: first.function.name,
      target: first.target,
      permissions: app.permissions,
      pageCount: pages.length,
      toolCount: tools.length,
    };
  } finally {
    reader.free();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  checkAgentEntry(process.argv[2])
    .then((summary) => console.log(JSON.stringify(summary, null, 2)))
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
