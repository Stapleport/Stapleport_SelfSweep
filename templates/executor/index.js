import { admin } from './src/admin.js';
export { MerchantSigner } from './src/consoleWorker.js';

const signer = env => env.SWEEP_ENGINE.getByName('signer');

const cors = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store',
};
const role = 'executor';

export default {
  async scheduled(_controller, env) {
    await signer(env).tick();
  },

  async fetch(request, env) {
    const { pathname, search } = new URL(request.url);
    const missing = () => new Response(null, { status: 404 });
    if (search || request.headers.has('Authorization')) return missing();
    if (pathname === '/api/v2/sweep-admin' || pathname === '/api/v2/sweep-channel') {
      return admin(request, signer(env), pathname === '/api/v2/sweep-channel');
    }
    if (pathname === '/api/v2/sweep-public') {
      const headers = { ...cors, 'Access-Control-Allow-Methods': 'GET, OPTIONS' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
      if (request.method !== 'GET') return new Response(null, { status: 405, headers });
      try {
        return Response.json(await signer(env).publicStatus(), { headers });
      } catch {
        return new Response(null, { status: 503, headers });
      }
    }
    if (pathname !== '/api/health') return missing();
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: cors });
    const executor = await signer(env).health().catch(() => null);
    return Response.json({ service: 'collect-selfhosted', role, read: false, executor }, { headers: cors });
  },
};
