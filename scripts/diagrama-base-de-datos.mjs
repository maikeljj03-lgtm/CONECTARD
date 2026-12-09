// Genera el diagrama entidad-relación de la base de datos de ConectaRD como página HTML.
//
// Uso: node scripts/diagrama-base-de-datos.mjs [archivo-de-salida.html]
// Monta la base en memoria con supabase/setup-completo.sql (la misma estructura que el proyecto
// en Supabase), lee las tablas, columnas y relaciones, y dibuja el diagrama con Mermaid.
// No necesita contraseña ni conexión a Supabase (la página sí usa internet para cargar Mermaid).
import { writeFileSync } from 'node:fs';
import { boot } from '../tests/supabase/harness.mjs';

const out = process.argv[2] ?? 'diagrama-base-de-datos.html';
const db = await boot();

const tables = (await db.query(`
  select c.relname as table_name, obj_description(c.oid) as comment
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
  order by c.relname`)).rows;

const columns = (await db.query(`
  select table_name, column_name, data_type, udt_name, is_nullable, ordinal_position
  from information_schema.columns
  where table_schema = 'public' and table_name in (select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p'))
  order by table_name, ordinal_position`)).rows;

const keys = (await db.query(`
  select tc.table_name, kcu.column_name, tc.constraint_type
  from information_schema.table_constraints tc
  join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema
  where tc.table_schema = 'public' and tc.constraint_type in ('PRIMARY KEY', 'UNIQUE')`)).rows;

const fks = (await db.query(`
  select cl.relname as table_name, att.attname as column_name, fcl.relname as ref_table, fn.nspname as ref_schema
  from pg_constraint con
  join pg_class cl on cl.oid = con.conrelid
  join pg_namespace n on n.oid = cl.relnamespace
  join pg_class fcl on fcl.oid = con.confrelid
  join pg_namespace fn on fn.oid = fcl.relnamespace
  join lateral unnest(con.conkey) as k(attnum) on true
  join pg_attribute att on att.attrelid = con.conrelid and att.attnum = k.attnum
  where con.contype = 'f' and n.nspname = 'public'
  order by cl.relname, att.attname`)).rows;

const views = (await db.query(`select table_name from information_schema.views where table_schema = 'public' order by 1`)).rows.map((r) => r.table_name);
const functions = Number((await db.query(`select count(*) n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows[0].n);

const pk = new Set(keys.filter((k) => k.constraint_type === 'PRIMARY KEY').map((k) => `${k.table_name}.${k.column_name}`));
const uk = new Set(keys.filter((k) => k.constraint_type === 'UNIQUE').map((k) => `${k.table_name}.${k.column_name}`));
const fkSet = new Set(fks.map((f) => `${f.table_name}.${f.column_name}`));
const typeName = (c) => (c.data_type === 'ARRAY' ? c.udt_name.replace(/^_/, '') + '[]' : c.data_type === 'USER-DEFINED' ? c.udt_name : c.data_type)
  .replace('timestamp with time zone', 'timestamptz').replace('character varying', 'varchar').replace('double precision', 'float8')
  .replace(/\s+/g, '_').replace(/\[\]/, '_array');

let mermaid = 'erDiagram\n';
const usesAuth = fks.some((f) => f.ref_schema === 'auth');
if (usesAuth) mermaid += '  auth_users {\n    uuid id PK\n    text email\n  }\n';
for (const t of tables) {
  mermaid += `  ${t.table_name} {\n`;
  for (const c of columns.filter((col) => col.table_name === t.table_name)) {
    const id = `${t.table_name}.${c.column_name}`;
    const marks = [pk.has(id) && 'PK', fkSet.has(id) && 'FK', !pk.has(id) && uk.has(id) && 'UK'].filter(Boolean).join(',');
    mermaid += `    ${typeName(c)} ${c.column_name}${marks ? ' ' + marks : ''}\n`;
  }
  mermaid += '  }\n';
}
for (const f of fks) {
  const ref = f.ref_schema === 'auth' ? 'auth_users' : f.ref_table;
  mermaid += `  ${ref} ||--o{ ${f.table_name} : "${f.column_name}"\n`;
}

const now = new Date().toLocaleString('es-DO', { dateStyle: 'long', timeStyle: 'short' });
const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ConectaRD · Diagrama de la base de datos</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; font-family: Arial, Helvetica, sans-serif; background: #f2f6f5; color: #182326; }
  body { display: flex; flex-direction: column; }
  header { display: flex; flex-wrap: wrap; gap: 10px 24px; align-items: center; padding: 12px 20px; background: #07383a; color: #fff; }
  header h1 { margin: 0; font-size: 20px; }
  header h1 span { color: #74e1d8; }
  header p { margin: 0; color: #a8d9d5; font-size: 13px; }
  .actions { margin-left: auto; display: flex; gap: 8px; align-items: center; }
  .zoom-level { min-width: 52px; text-align: center; color: #a8d9d5; font-size: 13px; }
  button { border: 0; border-radius: 999px; padding: 9px 16px; font-weight: bold; cursor: pointer; background: #009f98; color: #fff; font-size: 14px; }
  button.ghost { background: transparent; border: 1px solid #74e1d8; color: #74e1d8; min-width: 42px; }
  #stage { position: relative; flex: 1; overflow: hidden; cursor: grab; touch-action: none; }
  #stage.dragging { cursor: grabbing; }
  #diagram { margin: 0; width: 100%; height: 100%; }
  #diagram svg { width: 100% !important; height: 100% !important; max-width: none !important; }
  #loading { position: absolute; inset: 0; display: grid; place-items: center; color: #526466; font-size: 15px; }
  footer { padding: 8px 20px; font-size: 12px; color: #526466; background: #ffffff; border-top: 1px solid #e1e9e7; }
</style>
</head>
<body>
<header>
  <h1>Conecta<span>RD</span> · Base de datos</h1>
  <p>${tables.length} tablas · ${fks.length} relaciones · ${views.length} vistas · ${functions} funciones · generado el ${now}</p>
  <div class="actions">
    <button class="ghost" onclick="zoomBy(1 / 1.4)" title="Alejar">−</button>
    <span class="zoom-level" id="level">100%</span>
    <button class="ghost" onclick="zoomBy(1.4)" title="Acercar">+</button>
    <button class="ghost" onclick="fit()">Ver todo</button>
    <button onclick="downloadSvg()">Descargar imagen (SVG)</button>
  </div>
</header>
<div id="stage">
  <div id="loading">Dibujando el diagrama…</div>
  <pre class="mermaid" id="diagram">
${mermaid}</pre>
</div>
<footer>Rueda del ratón: acercar o alejar donde apuntas · Arrastrar: moverte · PK = clave principal · FK = enlace a otra tabla · UK = valor único · Vistas públicas: ${views.join(', ') || '—'}.</footer>
<script type="module">
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  mermaid.initialize({ startOnLoad: false, maxTextSize: 500000, maxEdges: 2000, theme: 'base',
    themeVariables: { primaryColor: '#e6f4f2', primaryBorderColor: '#009f98', lineColor: '#07383a', fontFamily: 'Arial', fontSize: '18px' },
    er: { useMaxWidth: false, fontSize: 16 } });
  await mermaid.run({ querySelector: '#diagram' });
  document.getElementById('loading').remove();
  window.setupViewer();
</script>
<script>
  // Zoom de verdad sobre el dibujo vectorial: se cambia el viewBox del SVG, así el texto se ve nítido a cualquier tamaño.
  let svg, full, vb;
  function setupViewer() {
    svg = document.querySelector('#diagram svg');
    if (!svg) return;
    const box = svg.viewBox.baseVal;
    full = { x: box.x, y: box.y, w: box.width, h: box.height };
    svg.removeAttribute('width'); svg.removeAttribute('height'); svg.style.maxWidth = 'none';
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    fit();
    const stage = document.getElementById('stage');
    stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.25 : 1 / 1.25); }, { passive: false });
    let last = null;
    stage.addEventListener('pointerdown', (e) => { last = { x: e.clientX, y: e.clientY }; stage.setPointerCapture(e.pointerId); stage.classList.add('dragging'); });
    stage.addEventListener('pointermove', (e) => {
      if (!last) return;
      const k = vb.w / svg.getBoundingClientRect().width * ratioFix();
      vb.x -= (e.clientX - last.x) * k; vb.y -= (e.clientY - last.y) * k;
      last = { x: e.clientX, y: e.clientY }; apply();
    });
    const end = () => { last = null; stage.classList.remove('dragging'); };
    stage.addEventListener('pointerup', end); stage.addEventListener('pointercancel', end);
    window.addEventListener('resize', apply);
  }
  // Con «meet», el dibujo usa la escala menor de las dos: corrige el paso de píxeles a unidades del SVG.
  function ratioFix() {
    const r = svg.getBoundingClientRect();
    return Math.max(1, (vb.h / r.height) / (vb.w / r.width));
  }
  function apply() {
    svg.setAttribute('viewBox', vb.x + ' ' + vb.y + ' ' + vb.w + ' ' + vb.h);
    document.getElementById('level').textContent = Math.round(full.w / vb.w * 100) + '%';
  }
  function fit() { if (!full) return; vb = { ...full }; apply(); }
  function toSvgPoint(clientX, clientY) {
    const p = svg.createSVGPoint(); p.x = clientX; p.y = clientY;
    return p.matrixTransform(svg.getScreenCTM().inverse());
  }
  function zoomAt(clientX, clientY, factor) {
    if (!vb) return;
    const newW = Math.min(full.w * 1.5, Math.max(full.w / 80, vb.w / factor));
    const real = vb.w / newW;
    const p = toSvgPoint(clientX, clientY);
    vb = { x: p.x - (p.x - vb.x) / real, y: p.y - (p.y - vb.y) / real, w: vb.w / real, h: vb.h / real };
    apply();
  }
  function zoomBy(factor) { const r = svg.getBoundingClientRect(); zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor); }
  function downloadSvg() {
    if (!svg) return alert('El diagrama todavía se está dibujando.');
    const copy = svg.cloneNode(true);
    copy.setAttribute('viewBox', full.x + ' ' + full.y + ' ' + full.w + ' ' + full.h);
    copy.setAttribute('width', full.w); copy.setAttribute('height', full.h);
    const blob = new Blob([copy.outerHTML], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'conectard-base-de-datos.svg';
    a.click();
  }
</script>
</body>
</html>
`;
writeFileSync(out, html);
console.log(`Diagrama: ${tables.length} tablas, ${fks.length} relaciones → ${out}`);
process.exit(0);
