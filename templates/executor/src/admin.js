const consoleOrigin = 'https://collect.stapleport.com';

export async function admin(request, signer, channel) {
  const { origin } = new URL(request.url);
  const source = request.headers.get('Origin');
  const localChallenge = source === null && !channel && request.method === 'GET' &&
    request.headers.get('Sec-Fetch-Site') === 'same-origin';
  if (source !== consoleOrigin && source !== origin && !localChallenge) return new Response(null, { status: 404 });
  const headers = {
    'Access-Control-Allow-Origin': source ?? origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store', Vary: 'Origin, Sec-Fetch-Site',
    'Content-Type': 'application/json',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST' && (channel || request.method !== 'GET')) return new Response(null, { status: 405, headers });
  try {
    let body;
    if (request.method === 'POST') {
      if (request.headers.get('Content-Type') !== 'application/json' ||
        request.headers.has('Content-Encoding') || !request.body) return new Response(null, { status: 400, headers });
      const chunks = [];
      let length = 0;
      for await (const chunk of request.body) {
        length += chunk.byteLength;
        if (length > (channel ? 2048 : 32768)) return new Response(null, { status: 413, headers });
        chunks.push(chunk);
      }
      body = new Blob(chunks);
    }
    const response = await signer.fetch(new Request(origin + (channel ? '/internal/sweep-channel' : '/internal/sweep-admin'), {
      method: request.method, body, redirect: 'manual',
    }));
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
