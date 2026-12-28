// Static X-Api-Key verification for private personal Cloudflare Worker access.

export const COMMON_CORS_HEADERS = Object.freeze({
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Access-Control-Allow-Origin': '*',
  'Referrer-Policy': 'no-referrer',
});

function timingSafeStringEqual(left, right) {
  const encoder = new TextEncoder();
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a[i] || 0) ^ (b[i] || 0);
  }
  return diff === 0;
}

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...COMMON_CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

/**
 * Enforce static X-Api-Key configured via env.NOVEL_API_KEY.
 * Returns null if authorized, or a Response (401/503) if rejected.
 */
export function requireApiKey(request, env) {
  const expected = typeof env?.NOVEL_API_KEY === 'string' ? env.NOVEL_API_KEY.trim() : '';
  if (!expected) {
    return jsonResponse(
      { error: { code: 'API_KEY_NOT_CONFIGURED', message: 'Server API key is not configured.' } },
      503,
    );
  }
  const supplied = (request.headers.get('x-api-key') || '').trim();
  if (!supplied || !timingSafeStringEqual(supplied, expected)) {
    return jsonResponse(
      { error: { code: 'UNAUTHORIZED', message: 'Valid X-Api-Key header is required.' } },
      401,
    );
  }
  return null;
}
