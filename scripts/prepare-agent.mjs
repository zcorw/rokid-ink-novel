import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { AGENT_MARKER } from '../agent/lib/novel-experience.js';

export function validateApiEndpoint(value) {
  if (typeof value !== 'string' || !value.trim() || /YOUR[-_]/i.test(value)) {
    throw new Error('Set the deployed HTTPS apiUrl in agent.config.local.json before building the Agent');
  }
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash || url.search) {
    throw new Error('Use a credential-free HTTPS API URL without query/hash');
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')
    || host === 'example.com' || host.endsWith('.example.com')
    || host === 'example.net' || host.endsWith('.example.net')
    || host === 'example.org' || host.endsWith('.example.org')
    || /(?:^|\.)(?:invalid|example|test)$/.test(host)) {
    throw new Error('API endpoint must not be a reserved placeholder host');
  }
  return url.href.replace(/\/+$/, '');
}

export async function prepareAgent({
  configFile = 'agent.config.local.json',
  overrideConfig = null,
  allowLocalPreview = false,
} = {}) {
  let userConfig = {};
  if (overrideConfig) {
    userConfig = { ...overrideConfig };
  } else {
    try {
      userConfig = JSON.parse(await readFile(configFile, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!allowLocalPreview) {
        throw new Error(`Missing ${configFile}. Copy agent.config.example.json to ${configFile} and set apiUrl + apiKey.`);
      }
    }
  }

  const config = {
    apiUrl: '',
    apiKey: '',
    dochubProjectKey: 'rokid-ink-novel',
    dochubSlotKey: 'default',
    utcOffsetMinutes: 480,
    requestTimeoutMs: 10000,
    ...userConfig,
  };

  if (!Number.isInteger(config.utcOffsetMinutes) || Math.abs(config.utcOffsetMinutes) > 840) {
    throw new Error('utcOffsetMinutes must be an integer from -840 to 840');
  }
  if (!Number.isInteger(config.requestTimeoutMs) || config.requestTimeoutMs < 1000 || config.requestTimeoutMs > 60000) {
    throw new Error('requestTimeoutMs must be 1000–60000');
  }

  if (!allowLocalPreview) {
    config.apiUrl = validateApiEndpoint(config.apiUrl);
    if (typeof config.apiKey !== 'string' || !config.apiKey.trim() || /YOUR[-_]/i.test(config.apiKey)) {
      throw new Error('Set a non-placeholder static apiKey in agent.config.local.json before building the Agent');
    }
    config.apiKey = config.apiKey.trim();
  }

  await mkdir('agent/generated', { recursive: true });
  await writeFile('agent/generated/config.js', `// Local generated build configuration; ignored by Git.\nexport default ${JSON.stringify(config)};\n`);

  const report = {
    apiUrlConfigured: Boolean(config.apiUrl),
    apiKeyConfigured: Boolean(config.apiKey),
    dochubProjectKey: config.dochubProjectKey,
    previewProfile: { family: 'immersive-agent', width: 480, height: 352, fixedHardwareSize: false },
    marker: AGENT_MARKER,
  };
  await writeFile('agent/generated/preparation-report.json', JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  console.log(JSON.stringify(await prepareAgent({ configFile: values.config })));
}
