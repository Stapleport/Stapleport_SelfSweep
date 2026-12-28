import { collectRead } from './site/collect-reads.js';

const cors = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store',
};
const role = 'read';
const reads = new Set(['/api/chains', '/api/contract/call', '/api/rpc']);

export default {
  async fetch(request) {
    const { pathname, search } = new URL(request.url);
    const missing = () => new Response(null, { status: 404 });
    if (search || request.headers.has('Authorization')) return missing();
    if (pathname === '/' && request.method === 'GET') {
      return new Response('Stapleport Collect (' + role + ')\nhttps://collect.stapleport.com/#/selfhosted/console');
    }
    if (pathname !== '/api/health' && !reads.has(pathname)) return missing();
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (reads.has(pathname)) {
      const response = await collectRead(request, { ROLE: role });
      for (const [key, value] of Object.entries(cors)) response.headers.set(key, value);
      return response;
    }
    if (request.method !== 'GET') return new Response(null, { status: 405, headers: cors });
    const executor = null;
    return Response.json({ service: 'collect-selfhosted', role, read: true, executor }, { headers: cors });
  },
};
