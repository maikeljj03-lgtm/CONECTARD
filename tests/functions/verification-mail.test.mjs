// Prueba la función verification-mail con Deno simulado y red interceptada (sin envíos reales).
const results = [];
const check = (desc, cond, info = '') => results.push({ desc, pass: !!cond, info });
const env = { RESEND_API_KEY: 're_prueba', SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'service' };
let handler = null;
globalThis.Deno = { env: { get: (n) => env[n] }, serve: (fn) => { handler = fn; } };

const RID = '11111111-2222-4333-8444-555555555555';
const users = {
  org: { id: 'a0000000-0000-4000-8000-00000000000a', email: 'club@verde.do', name: 'Pepe <b>Verde</b>' },
  admin1: { id: 'b0000000-0000-4000-8000-0000000000b1', email: 'ana@admin.do', name: 'Ana Admin' },
  admin2: { id: 'b0000000-0000-4000-8000-0000000000b2', email: 'beto@admin.do', name: 'Beto Admin' },
};
const tokens = { 'jwt-org': users.org, 'jwt-admin': users.admin1 };
let net;
const reset = (over = {}) => {
  net = {
    calls: [], resend: [],
    request: { id: RID, user_id: 'a0000000-0000-4000-8000-00000000000a', requested_role: 'institution', organization_name: 'Junta <Verde>', organization_type: 'junta_de_vecinos', rnc: '123456789', contact_name: 'Pepe', coverage_area: 'Los Alcarrizos', document_paths: ['a/a.pdf', 'a/b.pdf'], status: 'pending', review_notes: null, admin_mailed_at: null, result_mailed_at: null },
    admins: ['b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000b2'],
    ...over,
  };
};
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  const method = (init.method ?? (typeof input === 'string' ? 'GET' : input.method) ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers ?? (typeof input === 'string' ? undefined : input.headers));
  let body = init.body ?? (typeof input === 'string' ? null : await input.text());
  if (body && typeof body !== 'string') body = await new Response(body).text();
  net.calls.push({ url, method, headers, body });
  const auth = headers.get('Authorization') ?? '';
  const wantsObject = (headers.get('Accept') ?? '').includes('vnd.pgrst.object');
  const rows = (list) => (wantsObject ? (list[0] ? json(list[0]) : json({ message: 'no rows' }, 406)) : json(list));
  if (url === 'https://api.resend.com/emails') {
    const r = net.resend.shift() ?? { status: 200, data: { id: 'em_1' } };
    return json(r.data, r.status);
  }
  if (url.includes('/auth/v1/user')) {
    const user = tokens[auth.replace('Bearer ', '')];
    return user ? json({ id: user.id, email: user.email }) : json({ message: 'invalid' }, 401);
  }
  const adminUser = /\/auth\/v1\/admin\/users\/([^/?]+)/.exec(url);
  if (adminUser) {
    if (auth !== 'Bearer service') return json({ message: 'denied' }, 403);
    const user = Object.values(users).find((u) => u.id === adminUser[1]);
    return user ? json({ id: user.id, email: user.email }) : json({ message: 'not found' }, 404);
  }
  if (url.includes('/rest/v1/rpc/is_admin')) return json(tokens[auth.replace('Bearer ', '')]?.id?.startsWith('b0') ?? false);
  if (url.includes('/rest/v1/profiles')) {
    if (url.includes('role=eq.administrator')) return rows(net.admins.map((id) => ({ id })));
    const id = /id=eq\.([^&]+)/.exec(url)?.[1];
    const user = Object.values(users).find((u) => u.id === id);
    return rows(user ? [{ full_name: user.name }] : []);
  }
  if (url.includes('/rest/v1/verification_requests')) {
    if (auth !== 'Bearer service') return json({ message: 'denied' }, 403);
    const id = /id=eq\.([^&]+)/.exec(url)?.[1];
    const row = id === net.request.id ? net.request : null;
    if (method === 'GET') return rows(row ? [row] : []);
    if (method === 'PATCH') {
      const patch = JSON.parse(body);
      const column = Object.keys(patch)[0];
      const onlyIfNull = url.includes(`${column}=is.null`);
      if (!row || (onlyIfNull && row[column] !== null)) return json([]);
      row[column] = patch[column];
      return json([{ id: row.id }]);
    }
  }
  throw new Error('URL inesperada ' + method + ' ' + url);
};
const call = async ({ token, body, method = 'POST', origin = 'https://conectard.do' } = {}) => {
  const headers = { 'content-type': 'application/json', Origin: origin };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await handler(new Request('https://demo.supabase.co/functions/v1/verification-mail', { method, headers, body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined }));
  const text = await res.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const sends = () => net.calls.filter((c) => c.url === 'https://api.resend.com/emails').map((c) => JSON.parse(c.body));

await import('./.dist/verifmail.mjs');

// --- La organización envía su solicitud
reset();
let r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'submitted' } });
let s = sends();
check('Al enviarla: correo a cada administrador', r.status === 200 && r.data.sent === 2 && s.filter((m) => m.subject.startsWith('Nueva solicitud')).map((m) => m.to[0]).sort().join() === 'ana@admin.do,beto@admin.do', JSON.stringify([r.data, s.map((m) => m.to)]));
const adminMail = s.find((m) => m.to[0] === 'ana@admin.do');
check('El correo al admin trae los datos y el enlace para revisar', adminMail.text.includes('Junta <Verde>') && adminMail.text.includes('institución') && adminMail.text.includes('Junta de vecinos') && adminMail.text.includes('club@verde.do') && adminMail.text.includes('Documentos: 2') && adminMail.html.includes('href="https://conectard.do/admin/verificaciones"'), adminMail.text);
check('El HTML del admin no deja inyectar etiquetas', !adminMail.html.includes('<Verde>') && !adminMail.html.includes('<b>Verde') && adminMail.html.includes('Junta &lt;Verde&gt;'));
const receipt = s.find((m) => m.to[0] === 'club@verde.do');
check('La organización recibe el acuse "Recibimos tu solicitud"', receipt && receipt.subject === 'Recibimos tu solicitud de verificación' && receipt.text.includes('Hola, Pepe') && r.data.applicantMailed === true, JSON.stringify(receipt?.subject));
check('Queda marcado que ya se avisó', net.request.admin_mailed_at !== null);
r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'submitted' } });
check('Llamarla otra vez no repite los correos', r.data.sent === 0 && sends().length === 3, JSON.stringify(r.data));

reset();
r = await call({ token: 'jwt-admin', body: { requestId: RID, event: 'submitted' } });
check('Nadie puede avisar en nombre de otra organización', r.status === 403 && sends().length === 0);

reset({ admins: ['b0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-0000000000b2'] });
net.resend = [
  { status: 403, data: { message: 'You can only send testing emails to your own email address (ana@admin.do). To send emails to other recipients, please verify a domain' } },
  { status: 403, data: { message: 'You can only send testing emails to your own email address (ana@admin.do).' } },
];
r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'submitted' } });
s = sends();
check('Resend en modo de prueba: el aviso al admin va al correo dueño de Resend', r.data.sent === 1 && r.data.sandbox === true && s[2].to[0] === 'ana@admin.do' && s[2].subject.startsWith('Nueva solicitud'), JSON.stringify([r.data, s.map((m) => m.to)]));

reset();
net.resend = [{ status: 500, data: { message: 'boom' } }, { status: 500, data: { message: 'boom' } }];
r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'submitted' } });
check('Si no sale ningún aviso al admin, se puede volver a intentar', r.data.sent === 0 && net.request.admin_mailed_at === null, JSON.stringify([r.data, net.request.admin_mailed_at]));

reset({ request: { ...(reset(), net.request), status: 'approved' } });
r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'submitted' } });
check('Una solicitud ya revisada no vuelve a avisar al admin', r.data.sent === 0 && sends().length === 0);

// --- La administración la revisa
reset(); net.request.status = 'approved';
r = await call({ token: 'jwt-admin', body: { requestId: RID, event: 'reviewed' } });
s = sends();
check('Aprobada: correo de confirmación a la organización', r.status === 200 && r.data.sent === 1 && s.length === 1 && s[0].to[0] === 'club@verde.do' && s[0].subject.includes('fue verificada') && s[0].text.includes('rol de institución'), JSON.stringify([r.data, s[0]?.subject]));
check('Aprobada: enlace para abrir la app', s[0].html.includes('href="https://conectard.do/inicio"'));
r = await call({ token: 'jwt-admin', body: { requestId: RID, event: 'reviewed' } });
check('El resultado no se manda dos veces', r.data.sent === 0 && sends().length === 1);

reset(); net.request.status = 'rejected'; net.request.review_notes = 'El RNC <no> coincide';
r = await call({ token: 'jwt-admin', body: { requestId: RID, event: 'reviewed' } });
s = sends();
check('Rechazada: correo con el motivo y enlace para enviar otra', r.data.sent === 1 && s[0].subject === 'Tu solicitud de verificación fue rechazada' && s[0].text.includes('Motivo: El RNC <no> coincide') && s[0].html.includes('El RNC &lt;no&gt; coincide') && s[0].html.includes('/verificacion"'), s[0]?.text);

reset(); net.request.status = 'approved';
r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'reviewed' } });
check('Solo la administración puede mandar el resultado', r.status === 403 && sends().length === 0);

reset();
r = await call({ token: 'jwt-admin', body: { requestId: RID, event: 'reviewed' } });
check('No se manda resultado de una solicitud pendiente', r.status === 409 && sends().length === 0);

reset(); net.request.status = 'approved';
net.resend = [{ status: 403, data: { message: 'You can only send testing emails to your own email address (ana@admin.do).' } }];
r = await call({ token: 'jwt-admin', body: { requestId: RID, event: 'reviewed' } });
check('Resend en modo de prueba: lo indica y deja reintentar', r.data.sent === 0 && r.data.sandbox === true && net.request.result_mailed_at === null, JSON.stringify(r.data));

// --- Entradas malas
reset();
r = await call({ body: { requestId: RID, event: 'submitted' } });
check('Sin sesión → 401', r.status === 401);
r = await call({ token: 'jwt-org', body: { requestId: 'x', event: 'submitted' } });
check('Id no válido → 400', r.status === 400);
r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'otro' } });
check('Evento desconocido → 400', r.status === 400);
r = await call({ token: 'jwt-org', body: { requestId: '99999999-2222-4333-8444-555555555555', event: 'submitted' } });
check('Solicitud que no existe → 404', r.status === 404);
delete env.RESEND_API_KEY;
r = await call({ token: 'jwt-org', body: { requestId: RID, event: 'submitted' } });
check('Sin clave de Resend no falla: solo no envía', r.status === 200 && r.data.sent === 0 && sends().length === 0);
env.RESEND_API_KEY = 're_prueba';
r = await call({ method: 'OPTIONS' });
check('CORS', r.status === 200);
r = await call({ method: 'GET', token: 'jwt-org' });
check('GET → 405', r.status === 405);

const fails = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - fails.length}/${results.length} pasan`);
process.exit(fails.length ? 1 : 0);
