// API pública: límite por IP y respuestas básicas (red simulada).
const results = [];
const check = (desc, cond, info = '') => results.push({ desc, pass: !!cond, info });
const env = { SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_ANON_KEY: 'anon' };
let handler = null;
globalThis.Deno = { env: { get: (n) => env[n] }, serve: (fn) => { handler = fn; } };
let restCalls = 0;
globalThis.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input.url;
  restCalls++;
  if (url.includes('/rest/v1/public_reports')) return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
  if (url.includes('/rest/v1/rpc/public_stats')) return new Response(JSON.stringify({ total: 3 }), { status: 200, headers: { 'content-type': 'application/json' } });
  return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
};
await import('./.dist/publicapi.mjs');
const call = (path, ip = '1.2.3.4', method = 'GET') => handler(new Request(`https://demo.supabase.co/functions/v1/public-api${path}`, { method, headers: { 'x-forwarded-for': `${ip}, 10.0.0.1` } }));

let r = await call('/v1/reports?limit=5');
check('GET /v1/reports responde 200', r.status === 200, String(r.status));
r = await call('/v1/openapi.json');
check('openapi.json responde 200', r.status === 200);
r = await call('/v1/reports', '1.2.3.4', 'POST');
check('POST → 405', r.status === 405);
let last;
for (let i = 0; i < 125; i++) last = await call('/v1/reports?limit=1', '9.9.9.9');
const body = await last.json();
check('Pasadas 120 peticiones en un minuto desde la misma IP → 429', last.status === 429 && /Demasiadas/.test(body.error), `${last.status} ${JSON.stringify(body)}`);
check('…con Retry-After', Number(last.headers.get('Retry-After')) > 0);
const before = restCalls;
await call('/v1/reports?limit=1', '9.9.9.9');
check('Bloqueada no consulta la base de datos', restCalls === before);
r = await call('/v1/reports?limit=1', '8.8.8.8');
check('Otra IP sigue funcionando', r.status === 200);

const lib = await import('./.dist/opendata.mjs');
const limiter = new lib.RateLimiter(2, 1000);
check('El límite se reinicia al pasar la ventana', limiter.hit('a', 0).allowed && limiter.hit('a', 10).allowed && !limiter.hit('a', 20).allowed && limiter.hit('a', 1001).allowed);
check('clientIp toma la primera de x-forwarded-for', lib.clientIp(new Headers({ 'x-forwarded-for': '5.6.7.8, 10.0.0.1' })) === '5.6.7.8' && lib.clientIp(new Headers()) === 'desconocida');

const bad = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - bad.length}/${results.length} pasan`);
process.exit(bad.length ? 1 : 0);
