const consoleOrigin = 'https://collect.stapleport.com';

export async function admin(request, signer) {
  if (request.headers.get('Origin') !== consoleOrigin) return new Response(null, { status: 404 });
  const headers = {
    'Access-Control-Allow-Origin': consoleOrigin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store', Vary: 'Origin',
    'Content-Type': 'application/json',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (!['GET', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers });
  try {
    let body;
    if (request.method === 'POST') {
      if (request.headers.get('Content-Type') !== 'application/json' ||
        request.headers.has('Content-Encoding') || !request.body) return new Response(null, { status: 400, headers });
      const chunks = [];
      let length = 0;
      for await (const chunk of request.body) {
        length += chunk.byteLength;
        if (length > 32768) return new Response(null, { status: 413, headers });
        chunks.push(chunk);
      }
      body = new Blob(chunks);
    }
    const { origin } = new URL(request.url);
    const response = await signer.fetch(new Request(origin + '/internal/sweep-admin', {
      method: request.method, body, redirect: 'error',
    }));
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
