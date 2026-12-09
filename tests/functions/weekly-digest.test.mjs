// Prueba la función weekly-digest con Deno simulado y red interceptada (sin envíos reales).
const results = [];
const check = (desc, cond, info = '') => results.push({ desc, pass: !!cond, info });
const env = { RESEND_API_KEY: 're_prueba', SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' };
let handler = null;
globalThis.Deno = { env: { get: (n) => env[n] }, serve: (fn) => { handler = fn; } };

const row = (over = {}) => ({ user_id: 'u1', email: 'ana@correo.do', full_name: 'Ana <b>Pérez</b>', province: 'Santiago', new_reports: 3, resolved_reports: 1, my_updates: 0, upcoming_events: 0, points_week: 12, ...over });
let net;
const reset = () => { net = { calls: [], rows: [row(), row({ user_id: 'u2', email: 'luis@correo.do', new_reports: 0, resolved_reports: 0 }), row({ user_id: 'u3', email: 'eva@correo.do' })], user: { id: 'u1', email: 'ana@correo.do' }, admin: true, secretOk: false, resend: [], urlSaved: null }; };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  const headers = new Headers(init.headers ?? (typeof input === 'string' ? undefined : input.headers));
  let body = init.body ?? (typeof input === 'string' ? null : await input.text());
  if (body && typeof body !== 'string') body = await new Response(body).text();
  net.calls.push({ url, headers, body });
  if (url === 'https://api.resend.com/emails') {
    const r = net.resend.shift() ?? { status: 200, data: { id: 'em_1' } };
    return json(r.data, r.status);
  }
  if (url === 'https://api.resend.com/emails/batch') {
    net.batches = (net.batches ?? 0) + 1;
    const r = net.resend.shift() ?? { status: 200, data: { data: JSON.parse(body).map((_, i) => ({ id: 'em_' + i })) } };
    return json(r.data, r.status);
  }
  const auth = headers.get('Authorization') ?? '';
  if (url.includes('/auth/v1/user')) return net.user && auth === 'Bearer jwt-admin' ? json(net.user) : json({ message: 'invalid' }, 401);
  if (url.includes('/rest/v1/rpc/is_admin')) return json(net.admin);
  if (url.includes('/rest/v1/rpc/digest_secret_matches')) return json(net.secretOk && JSON.parse(body).secret === 'b'.repeat(64));
  if (url.includes('/rest/v1/rpc/remember_project_url')) { net.urlSaved = JSON.parse(body).url; return json(null); }
  if (url.includes('/rest/v1/rpc/weekly_digest_rows')) return auth === 'Bearer service' ? json(net.rows) : json({ message: 'denied' }, 403);
  throw new Error('URL inesperada ' + url);
};
const call = async ({ headers = {}, method = 'POST', body = {} } = {}) => {
  const res = await handler(new Request('https://demo.supabase.co/functions/v1/weekly-digest', { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'POST' ? JSON.stringify(body) : undefined }));
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const sends = () => net.calls.filter((c) => c.url.startsWith('https://api.resend.com/emails')).flatMap((c) => [].concat(JSON.parse(c.body)).map((m) => ({ ...m, auth: c.headers.get('Authorization') })));

await import('./.dist/digest.mjs');
// Acelerar la pausa entre envíos.
const realTimeout = globalThis.setTimeout; globalThis.setTimeout = (fn) => realTimeout(fn, 0);

// --- tarea programada
reset(); net.secretOk = true;
let r = await call({ headers: { 'x-cron-secret': 'b'.repeat(64) } });
check('Lunes: con el secreto de Vault envía a quien tiene novedades', r.status === 200 && r.data.sent === 2 && r.data.skipped === 1 && r.data.candidates === 3, JSON.stringify(r.data));
let s = sends();
check('Lunes: no le escribe a quien no tuvo novedades', !s.some((m) => m.to[0] === 'luis@correo.do'));
check('Lunes: remitente de pruebas de Resend si no hay DIGEST_FROM', s[0].from === 'ConectaRD <onboarding@resend.dev>');
check('Lunes: clave de Resend en Authorization', s[0].auth === 'Bearer re_prueba');
check('Lunes: asunto con lo resuelto y sin [Prueba]', s[0].subject === 'Tu semana en ConectaRD: 1 problema resuelto');
check('Lunes: el nombre va escapado en el HTML (sin inyectar etiquetas)', s[0].html.includes('Hola, Ana') && !s[0].html.includes('<b>Pérez'));
check('Lunes: incluye versión de texto plano', s[0].text.includes('3 reportes nuevos en Santiago') && s[0].text.includes('Ganaste 12 puntos'));
check('Lunes: sin APP_URL no pone un botón roto', !s[0].html.includes('href=') && !s[0].text.includes('Abrir ConectaRD:'));

reset(); env.CRON_SECRET = 'secreto-viejo-de-entorno'; env.APP_URL = 'https://conectard.do/'; env.DIGEST_FROM = 'ConectaRD <resumen@conectard.do>';
r = await call({ headers: { 'x-cron-secret': 'secreto-viejo-de-entorno' } });
s = sends();
check('Lunes: también acepta CRON_SECRET del entorno', r.status === 200 && r.data.sent === 2);
check('Lunes: usa DIGEST_FROM y APP_URL (sin barra doble)', s[0].from === 'ConectaRD <resumen@conectard.do>' && s[0].html.includes('href="https://conectard.do/inicio"'));
delete env.CRON_SECRET; delete env.APP_URL; delete env.DIGEST_FROM;

reset(); net.secretOk = true; net.resend = [{ status: 500, data: { message: 'boom' } }];
r = await call({ headers: { 'x-cron-secret': 'b'.repeat(64) } });
check('Lunes: si el lote falla, lo cuenta sin romperse', r.status === 200 && r.data.sent === 0 && r.data.failed === 2, JSON.stringify(r.data));

reset(); net.secretOk = true;
net.rows = Array.from({ length: 250 }, (_, i) => row({ user_id: 'u' + i, email: `p${i}@correo.do` }));
r = await call({ headers: { 'x-cron-secret': 'b'.repeat(64) } });
check('Lunes: 250 personas en 3 lotes (100 + 100 + 50)', r.data.sent === 250 && net.batches === 3 && sends().length === 250, JSON.stringify(r.data));
check('Lunes: cada correo del lote va a una sola persona', sends().every((m) => m.to.length === 1) && new Set(sends().map((m) => m.to[0])).size === 250);
reset(); net.secretOk = true;
net.rows = Array.from({ length: 250 }, (_, i) => row({ user_id: 'u' + i, email: `p${i}@correo.do` }));
net.resend = [{ status: 200, data: { data: [] } }, { status: 429, data: { message: 'Too many requests' } }];
r = await call({ headers: { 'x-cron-secret': 'b'.repeat(64) } });
check('Lunes: si falla el segundo lote, los demás se envían igual', r.data.sent === 150 && r.data.failed === 100, JSON.stringify(r.data));

reset(); net.secretOk = true;
r = await call({ headers: { 'x-cron-secret': 'otro' } });
check('Secreto equivocado y sin sesión → 401, no envía', r.status === 401 && sends().length === 0);

// --- prueba desde la consola
reset();
r = await call({ headers: { Authorization: 'Bearer jwt-admin', Origin: 'http://localhost:8100' } });
s = sends();
check('Consola: el administrador recibe solo su resumen', r.status === 200 && r.data.to === 'ana@correo.do' && s.length === 1 && s[0].to[0] === 'ana@correo.do', JSON.stringify(r.data));
check('Consola: asunto marcado como [Prueba] y aviso en el correo', s[0].subject.startsWith('[Prueba]') && s[0].html.includes('Correo de prueba'));
check('Consola: el botón apunta a la app desde donde se pidió', s[0].html.includes('href="http://localhost:8100/inicio"'));
check('Consola: guarda la dirección del proyecto para los lunes', net.urlSaved === 'https://demo.supabase.co');

reset(); net.rows = [row({ new_reports: 0, resolved_reports: 0, my_updates: 0, upcoming_events: 0 })];
r = await call({ headers: { Authorization: 'Bearer jwt-admin' } });
check('Consola: envía aunque no haya novedades (para poder probar)', r.status === 200 && sends().length === 1);

reset(); net.admin = false;
r = await call({ headers: { Authorization: 'Bearer jwt-admin' } });
check('Consola: quien no es administrador → 403, no envía', r.status === 403 && sends().length === 0);

reset();
r = await call({ headers: { Authorization: 'Bearer jwt-otro' } });
check('Consola: sesión inválida → 401', r.status === 401 && sends().length === 0);

reset(); net.rows = [row({ user_id: 'otra' })];
r = await call({ headers: { Authorization: 'Bearer jwt-admin' } });
check('Consola: si no tiene el resumen activado lo explica (409)', r.status === 409 && /Activa/.test(r.data.error) && sends().length === 0);

reset(); net.resend = [{ status: 403, data: { message: 'You can only send testing emails to your own email address (Dueno@Correo.com). To send emails to other recipients, please verify a domain.' } }];
r = await call({ headers: { Authorization: 'Bearer jwt-admin' } });
s = sends();
check('Consola: con Resend en modo de prueba, la reenvía al correo dueño de Resend', r.status === 200 && r.data.sandbox === true && r.data.to === 'dueno@correo.com' && s.length === 2 && s[1].to[0] === 'dueno@correo.com', JSON.stringify(r.data));

reset(); net.resend = [{ status: 403, data: { message: 'You can only send testing emails to your own email address (x@y.com).' } }, { status: 500, data: { message: 'falló' } }];
r = await call({ headers: { Authorization: 'Bearer jwt-admin' } });
check('Consola: si tampoco se puede reenviar, explica el modo de prueba', r.status === 502 && /modo de prueba/.test(r.data.error), JSON.stringify(r.data));

reset(); net.resend = [{ status: 401, data: { message: 'API key is invalid' } }];
r = await call({ headers: { Authorization: 'Bearer jwt-admin' } });
check('Consola: clave de Resend mala → mensaje claro', r.status === 502 && /clave de Resend no es válida/.test(r.data.error));

delete env.RESEND_API_KEY; reset();
r = await call({ headers: { Authorization: 'Bearer jwt-admin' } });
check('Sin RESEND_API_KEY → 503 "no está activado"', r.status === 503 && /no está activado/.test(r.data.error)); env.RESEND_API_KEY = 're_prueba';

reset(); r = await call({ method: 'OPTIONS' });
check('CORS (la consola la llama desde el navegador)', r.status === 200);
reset(); r = await call({ method: 'GET' });
check('GET → 405', r.status === 405);

// --- módulo puro
const lib = await import('./.dist/digestlib.mjs');
check('cleanAppUrl rechaza direcciones raras', lib.cleanAppUrl('javascript:alert(1)') === '' && lib.cleanAppUrl('ftp://x') === '' && lib.cleanAppUrl('https://a.do///') === 'https://a.do');
check('Singular y plural correctos', lib.renderDigest(row({ new_reports: 1, resolved_reports: 2 }), '').text.includes('1 reporte nuevo') && lib.renderDigest(row({ resolved_reports: 2 }), '').subject.includes('2 problemas resueltos'));
check('Saca el correo dueño del error de Resend', lib.resendSandboxOwner('You can only send testing emails to your own email address (ana@gmail.com). To send…') === 'ana@gmail.com' && lib.resendSandboxOwner('otro error') === null);
check('Sin provincia dice "todo el país"', lib.renderDigest(row({ province: null }), '').text.includes('en todo el país'));

const fails = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - fails.length}/${results.length} pasan`);
process.exit(fails.length ? 1 : 0);
