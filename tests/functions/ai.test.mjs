const results = [];
const check = (desc, cond, info = '') => results.push({ desc, pass: !!cond, info });
const env = { GEMINI_API_KEY: 'clave-prueba', SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_ANON_KEY: 'anon' };
let handler = null;
globalThis.Deno = { env: { get: (n) => env[n] }, serve: (fn) => { handler = fn; } };
let net;
const reset = () => { net = { calls: [], user: { id: 'u1', email: 'x@y.do' }, quota: { data: 5, error: null }, gemini: [] }; };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
const out = (text) => ({ id: 'i1', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text }] }] });
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  let body = init.body ?? null; if (body && typeof body !== 'string') body = await new Response(body).text();
  const headers = new Headers(init.headers ?? (typeof input === 'string' ? undefined : input.headers));
  net.calls.push({ url, body, headers });
  if (url.startsWith('https://generativelanguage.googleapis.com/')) {
    const r = net.gemini.shift() ?? { status: 500, data: { error: { message: 'sin respuesta preparada' } } };
    if (r.throw) throw new Error('red caída');
    return json(r.data, r.status ?? 200);
  }
  if (url.includes('/auth/v1/user')) return net.user ? json(net.user) : json({ message: 'invalid' }, 401);
  if (url.includes('/rest/v1/rpc/consume_ai_quota')) return net.quota.error ? json(net.quota.error, 400) : json(net.quota.data);
  if (url.includes('/rest/v1/profiles')) return json({ full_name: 'Berta Vecina', role: 'citizen', province: 'Distrito Nacional' });
  if (url.includes('/rest/v1/public_reports')) return json([{ title: 'Hoyo en la calle', status: 'en_proceso', category: 'baches', created_at: '2026-11-20T10:00:00Z', municipality: 'DN', province: 'DN', support_count: 4, assigned_institution_name: 'Ayuntamiento DN' }]);
  if (url.includes('/rest/v1/rpc/my_progress')) return json({ points: 62, level_name: 'Colaborador', next_level_points: 150 });
  throw new Error('URL inesperada ' + url);
};
const call = async (body, { method = 'POST', auth = 'Bearer t' } = {}) => {
  const res = await handler(new Request('https://demo.supabase.co/functions/v1/x', { method, headers: { 'content-type': 'application/json', ...(auth ? { Authorization: auth } : {}) }, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }));
  const t = await res.text(); let data; try { data = JSON.parse(t); } catch { data = t; }
  return { status: res.status, data };
};
const gCalls = () => net.calls.filter((c) => c.url.startsWith('https://generativelanguage'));
const gBody = (i = 0) => JSON.parse(gCalls()[i].body);

// ---------------- foto
await import('./.dist/classify.mjs'); const classify = handler;
const img = Buffer.from('foto de prueba').toString('base64');
const good = JSON.stringify({ is_public_problem: true, category: 'baches', confidence: 'alta', title: 'Hoyo grande en la avenida', reason: 'Se ve un bache.' });
handler = classify;
reset(); net.gemini.push({ data: out(good) });
let r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: responde 200 con la sugerencia', r.status === 200 && r.data.suggestion?.category === 'baches' && r.data.suggestion.categoryLabel === 'Baches y vías', JSON.stringify(r.data));
check('Foto: devuelve lo que queda del límite', r.data.remaining === 5);
let b = gBody();
check('Foto: va a la Interactions API con la clave en x-goog-api-key', gCalls()[0].url === 'https://generativelanguage.googleapis.com/v1beta/interactions' && gCalls()[0].headers.get('x-goog-api-key') === 'clave-prueba');
check('Foto: modelo por defecto gemini-3.8-flash', b.model === 'gemini-3.8-flash');
check('Foto: imagen en base64 como bloque image', b.input[0].type === 'user_input' && b.input[0].content[0].type === 'image' && b.input[0].content[0].data === img && b.input[0].content[0].mime_type === 'image/jpeg');
check('Foto: pide JSON con el esquema', b.response_format?.type === 'text' && b.response_format.mime_type === 'application/json' && b.response_format.schema.required.includes('category'));
check('Foto: instrucciones del sistema como texto', typeof b.system_instruction === 'string' && b.system_instruction.includes('clasificador'));
check('Foto: no guarda la conversación en Google', b.store === false);
reset(); net.gemini.push({ data: out('```json\n' + good + '\n```') });
r = await call({ image: img, mediaType: 'image/png' });
check('Foto: entiende JSON envuelto en ```json', r.data.suggestion?.category === 'baches');
reset(); net.gemini.push({ data: out('no es json') });
r = await call({ image: img, mediaType: 'image/png' });
check('Foto: respuesta rara → sin sugerencia, sin romperse', r.status === 200 && r.data.suggestion === null);
reset(); net.gemini.push({ data: out(JSON.stringify({ is_public_problem: true, category: 'inventada', confidence: 'alta', title: 'xx', reason: '' })) });
r = await call({ image: img, mediaType: 'image/png' });
check('Foto: categoría que no existe → sin sugerencia', r.data.suggestion === null);
reset(); net.gemini.push({ status: 503, data: { error: { status: 'UNAVAILABLE', message: 'overloaded' } } }, { data: out(good) });
r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: modelo saturado → usa el de respaldo gemini-2.5-flash', r.status === 200 && gCalls().length === 2 && gBody(1).model === 'gemini-2.5-flash', JSON.stringify(r.data));
check('El principal (Gemini 3) lleva thinking_level; el respaldo 2.5 no (lo rechazaría)', gBody(0).generation_config.thinking_level === 'low' && !('thinking_level' in gBody(1).generation_config) && gBody(1).generation_config.max_output_tokens > 0, JSON.stringify([gBody(0).generation_config, gBody(1).generation_config]));
reset(); net.gemini.push({ status: 400, data: { error: { status: 'INVALID_ARGUMENT', message: 'Invalid value at generation_config' } } }, { data: out(good) });
r = await call({ image: img, mediaType: 'image/jpeg' });
check('Error raro del principal (400 que no es la clave) → prueba el respaldo', r.status === 200 && gCalls().length === 2, JSON.stringify(r.data));
reset(); net.gemini.push({ status: 429, data: { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } } }, { status: 429, data: { error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } } });
r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: sin cuota en los dos → 503 con mensaje claro', r.status === 503 && /límite de uso/.test(r.data.error) && !/activad/.test(r.data.error), JSON.stringify(r.data));
reset(); net.gemini.push({ status: 400, data: { error: { status: 'INVALID_ARGUMENT', message: 'API key not valid' } } });
r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: clave mala → no reintenta y avisa', r.status === 503 && gCalls().length === 1 && /configurado/.test(r.data.error), JSON.stringify(r.data));
reset(); net.gemini.push({ status: 404, data: { error: { status: 'NOT_FOUND', message: 'models/x is not found' } } }, { data: out(good) });
r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: modelo inexistente → prueba el de respaldo', r.status === 200 && gCalls().length === 2);
reset(); net.gemini.push({ throw: true }, { data: out(good) });
r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: caída de red → prueba el respaldo', r.status === 200);
env.GEMINI_MODEL = 'gemini-3.6-flash'; reset(); net.gemini.push({ data: out(good) });
await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: respeta el secreto GEMINI_MODEL', gBody().model === 'gemini-3.6-flash'); delete env.GEMINI_MODEL;
reset(); net.user = null; r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: sin sesión → 401 y no llama a Gemini', r.status === 401 && gCalls().length === 0);
reset(); r = await call({ image: img, mediaType: 'image/gif' });
check('Foto: formato no válido → 400', r.status === 400 && gCalls().length === 0);
reset(); net.quota.error = { code: 'P0001', message: 'Llegaste al límite de hoy.' }; r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: límite diario agotado → 429 y no llama a Gemini', r.status === 429 && gCalls().length === 0);
delete env.GEMINI_API_KEY; reset(); r = await call({ image: img, mediaType: 'image/jpeg' });
check('Foto: sin clave → 503 "no está activada" (la app oculta la ayuda)', r.status === 503 && /activad/.test(r.data.error)); env.GEMINI_API_KEY = 'clave-prueba';
reset(); r = await call(null, { method: 'OPTIONS' });
check('Foto: CORS OK', r.status === 200);

// ---------------- chat
await import('./.dist/chat.mjs'); const chat = handler;
const conv = { messages: [{ role: 'assistant', content: '¡Hola! ¿En qué te ayudo?' }, { role: 'user', content: '¿Cómo reporto un bache?' }, { role: 'assistant', content: 'Ve a /reportes/nuevo.' }, { role: 'user', content: '¿Y cómo va mi reporte?' }] };
reset(); net.gemini.push({ data: out('Tu reporte «Hoyo en la calle» está En proceso.') });
r = await call(conv);
check('Chat: responde 200 con el texto', r.status === 200 && r.data.reply.includes('En proceso') && r.data.remaining === 5, JSON.stringify(r.data));
b = gBody();
check('Chat: turnos reales (quita el saludo; user_input / model_output alternados)', JSON.stringify(b.input.map((s) => s.type)) === JSON.stringify(['user_input', 'model_output', 'user_input']) && b.input[2].content[0].text === '¿Y cómo va mi reporte?');
check('Chat: incluye el conocimiento y los datos de la cuenta', b.system_instruction.includes('asistente de ConectaRD') && b.system_instruction.includes('Hoyo en la calle') && b.system_instruction.includes('62'));
check('Chat: sin esquema JSON (texto libre)', !b.response_format);
reset(); net.gemini.push({ data: { steps: [] } });
r = await call(conv);
check('Chat: respuesta vacía → mensaje amable', r.status === 200 && /cuéntame|contarme/.test(r.data.reply));
reset(); net.gemini.push({ status: 503, data: { error: { status: 'UNAVAILABLE' } } }, { status: 503, data: { error: { status: 'UNAVAILABLE' } } });
r = await call(conv);
check('Chat: todo saturado → 503 "ocupado"', r.status === 503 && /ocupado/.test(r.data.error) && gCalls().length === 2);
reset(); r = await call({ messages: [{ role: 'user', content: 'x'.repeat(1501) }] });
check('Chat: mensaje muy largo → 400', r.status === 400 && gCalls().length === 0);
reset(); net.user = null; r = await call(conv);
check('Chat: sin sesión → 401', r.status === 401 && gCalls().length === 0);
delete env.GEMINI_API_KEY; reset(); r = await call(conv);
check('Chat: sin clave → 503 "no está activado"', r.status === 503 && /activad/.test(r.data.error)); env.GEMINI_API_KEY = 'clave-prueba';

reset(); net.gemini.push({ data: out('Se ve un bache grande. Puedes reportarlo en /reportes/nuevo.') });
r = await call({ ...conv, image: img, mediaType: 'image/jpeg' });
b = gBody();
check('Chat+foto: responde 200', r.status === 200 && r.data.reply.includes('bache'), JSON.stringify(r.data));
check('Chat+foto: la imagen va solo en la última pregunta, antes del texto', b.input.at(-1).content[0].type === 'image' && b.input.at(-1).content[0].data === img && b.input.at(-1).content[1].type === 'text' && b.input.slice(0, -1).every((st) => st.content.every((c) => c.type === 'text')));
check('Chat+foto: el sistema sabe qué hacer con fotos (sin identificar personas)', b.system_instruction.includes('adjuntar una foto') && b.system_instruction.includes('No identifiques personas'));
reset(); r = await call({ ...conv, image: img, mediaType: 'image/gif' });
check('Chat+foto: formato no válido → 400 sin llamar a Gemini', r.status === 400 && gCalls().length === 0);
reset(); r = await call({ ...conv, image: 'no es base64!!', mediaType: 'image/jpeg' });
check('Chat+foto: base64 roto → 400', r.status === 400 && gCalls().length === 0);
reset(); r = await call({ ...conv, image: 'A'.repeat(1_500_004), mediaType: 'image/jpeg' });
check('Chat+foto: foto demasiado grande → 400', r.status === 400 && gCalls().length === 0);
reset(); net.gemini.push({ data: out('ok') }); r = await call({ ...conv, image: null });
check('Chat: image null se trata como sin foto', r.status === 200 && gBody().input.at(-1).content.length === 1);

// ---------------- helper puro
const g = await import('./.dist/gemini.mjs');
check('Texto: ignora pasos que no son del modelo y partes no texto', g.extractGeminiText({ steps: [{ type: 'user_input', content: [{ type: 'text', text: 'no' }] }, { type: 'model_output', content: [{ type: 'thought' }, { type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }] }) === 'a\nb');
check('Texto: respuesta nula no rompe', g.extractGeminiText(null) === '');

const fails = results.filter((x) => !x.pass);
for (const x of results) console.log(x.pass ? 'OK ' : 'FALLA', x.desc, x.pass ? '' : x.info);
console.log(`\n${results.length - fails.length}/${results.length} pasan`);
process.exit(fails.length ? 1 : 0);
