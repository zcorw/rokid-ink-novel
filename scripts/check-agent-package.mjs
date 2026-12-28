import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateApiEndpoint } from './prepare-agent.mjs';

const require = createRequire(import.meta.url);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Safely parse static `export default <literal>` output emitted by the AIX minifier
 * without executing archive JavaScript.
 */
export function parseStaticDefault(source, member = 'generated module') {
  let offset = 0;
  function fail(message) { throw new Error(`${member}: ${message} at offset ${offset}`); }
  function space() {
    while (offset < source.length) {
      if (/\s/.test(source[offset])) { offset++; continue; }
      if (source.startsWith('//', offset)) {
        const end = source.indexOf('\n', offset + 2);
        offset = end < 0 ? source.length : end + 1;
        continue;
      }
      if (source.startsWith('/*', offset)) {
        const end = source.indexOf('*/', offset + 2);
        if (end < 0) fail('Unclosed comment');
        offset = end + 2;
        continue;
      }
      break;
    }
  }
  function word(expected) {
    space();
    if (!source.startsWith(expected, offset) || /[\w$]/.test(source[offset + expected.length] || '')) fail(`Expected ${expected}`);
    offset += expected.length;
  }
  function string() {
    const quote = source[offset++];
    let value = '';
    while (offset < source.length) {
      let ch = source[offset++];
      if (ch === quote) return value;
      if (quote === '`' && ch === '$' && source[offset] === '{') fail('Template interpolation is forbidden');
      if (quote !== '`' && (ch === '\n' || ch === '\r')) fail('Unescaped string line break');
      if (ch !== '\\') { value += ch; continue; }
      if (offset >= source.length) fail('Unclosed escape');
      ch = source[offset++];
      const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0' };
      if (Object.hasOwn(escapes, ch)) value += escapes[ch];
      else if (ch === 'x' || ch === 'u') {
        let digits;
        if (ch === 'u' && source[offset] === '{') {
          const end = source.indexOf('}', ++offset);
          if (end < 0) fail('Unclosed Unicode escape');
          digits = source.slice(offset, end); offset = end + 1;
        } else {
          const count = ch === 'x' ? 2 : 4;
          digits = source.slice(offset, offset + count); offset += count;
        }
        value += String.fromCodePoint(Number.parseInt(digits, 16));
      } else value += ch;
    }
    fail('Unclosed string');
  }
  function value(depth = 0) {
    if (depth > 100) fail('Literal nesting is too deep');
    space();
    const ch = source[offset];
    if (ch === '"' || ch === "'" || ch === '`') return string();
    if (ch === '{') {
      offset++;
      const result = Object.create(null);
      space();
      while (source[offset] !== '}') {
        space();
        let key;
        if (source[offset] === '"' || source[offset] === "'") key = string();
        else {
          const id = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(offset));
          if (!id) fail('Expected static property name');
          key = id[0]; offset += key.length;
        }
        if (Object.hasOwn(result, key)) fail('Duplicate property');
        space();
        if (source[offset++] !== ':') fail('Expected property colon');
        result[key] = value(depth + 1);
        space();
        if (source[offset] === '}') break;
        if (source[offset++] !== ',') fail('Expected property comma');
        space();
      }
      offset++;
      return result;
    }
    if (ch === '[') {
      offset++;
      const result = [];
      space();
      while (source[offset] !== ']') {
        result.push(value(depth + 1));
        space();
        if (source[offset] === ']') break;
        if (source[offset++] !== ',') fail('Expected array comma');
        space();
      }
      offset++;
      return result;
    }
    for (const [lit, res] of [['true', true], ['false', false], ['null', null], ['!0', true], ['!1', false]]) {
      if (source.startsWith(lit, offset)) { offset += lit.length; return res; }
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(offset));
    if (number) {
      offset += number[0].length;
      return Number(number[0]);
    }
    fail('Only static data literals are supported');
  }
  word('export'); word('default');
  const result = value();
  space();
  if (source[offset] === ';') { offset++; space(); }
  if (offset !== source.length) fail('Unexpected code after default data');
  return result;
}

async function officialArchive(path) {
  const bytes = await readFile(resolve(path));
  const directory = dirname(require.resolve('@yodaos-pkg/aix-cli/package.json'));
  const { AixReaderWasm } = require(join(directory, 'dist', 'pkg', 'aix_web.js'));
  const reader = new AixReaderWasm(new Uint8Array(bytes));
  return {
    bytes: bytes.length,
    parser: '@yodaos-pkg/aix-cli bundled AixReaderWasm',
    read_file: (name) => reader.read_file(name),
    free: () => reader.free(),
  };
}

export async function checkAgentPackage(artifactPath, { readArchive = officialArchive } = {}) {
  const archive = await readArchive(artifactPath);
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const configBytes = await archive.read_file('generated/config.js');
    const config = parseStaticDefault(decoder.decode(configBytes), 'generated/config.js');
    if (!object(config)) throw new Error('Packaged generated/config.js must be an object');
    const endpoint = validateApiEndpoint(config.apiUrl);
    if (typeof config.apiKey !== 'string' || !config.apiKey.trim() || /YOUR[-_]/i.test(config.apiKey)) {
      throw new Error('Packaged generated/config.js must contain a non-placeholder static apiKey');
    }
    return {
      status: 'passed',
      artifact: artifactPath,
      bytes: archive.bytes,
      apiEndpoint: endpoint,
      apiKeyConfigured: true,
      configModuleBytes: configBytes.byteLength,
      parser: archive.parser || 'injected archive reader',
    };
  } finally {
    if (typeof archive.free === 'function') archive.free();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  checkAgentPackage(process.argv[2])
    .then((summary) => console.log(JSON.stringify(summary, null, 2)))
    .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
