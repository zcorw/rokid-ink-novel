import { jsonResponse } from './auth.js';
import { handleNovelRequest } from './novel.js';
import { handleTranslateRequest } from './translate.js';
import { handleDocHubProxyRequest } from './dochub-proxy.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/health') {
      if (request.method !== 'GET') {
        return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET.' } }, 405, { Allow: 'GET' });
      }
      return jsonResponse({ ok: true, service: 'rokid-ink-novel' });
    }
    if (url.pathname === '/novel/translate' || url.pathname.startsWith('/novel/translate/jobs/')) {
      return handleTranslateRequest(request, env, { ctx });
    }
    if (url.pathname.startsWith('/novel/')) return handleNovelRequest(request, env);
    if (url.pathname.startsWith('/dochub/')) return handleDocHubProxyRequest(request, env);
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }, 404);
  },
};
