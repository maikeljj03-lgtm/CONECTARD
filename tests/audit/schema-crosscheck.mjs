// Cruza lo que la app pide a Supabase (tablas, vistas, columnas, RPC y parámetros) con lo que existe
// en la base de datos real (setup-completo.sql cargado en PGlite con la imitación de Supabase).
import { boot } from '../supabase/harness.mjs';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');

const db = await boot();
const cols = new Map(); // relación → Set(columnas)
for (const r of (await db.query(`select table_name, column_name from information_schema.columns where table_schema = 'public'`)).rows) {
  if (!cols.has(r.table_name)) cols.set(r.table_name, new Set());
  cols.get(r.table_name).add(r.column_name);
}
const funcs = new Map(); // nombre → [lista de nombres de argumentos por sobrecarga]
for (const r of (await db.query(`select p.proname, coalesce(p.proargnames, '{}') as names, p.pronargs, p.proargmodes from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows) {
  const names = (r.names ?? []).slice(0, r.pronargs);
  if (!funcs.has(r.proname)) funcs.set(r.proname, []);
  funcs.get(r.proname).push({ names, defaults: null });
}
// argumentos con valor por defecto
for (const r of (await db.query(`select p.proname, p.pronargdefaults, p.pronargs from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows) {
  for (const f of funcs.get(r.proname) ?? []) if (f.names.length === r.pronargs) f.required = r.pronargs - r.pronargdefaults;
}
// Permisos de ejecución para authenticated/anon
const exec = new Map();
for (const r of (await db.query(`select p.proname, has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`)).rows) {
  exec.set(r.proname, { auth: r.auth || exec.get(r.proname)?.auth, anon: r.anon || exec.get(r.proname)?.anon });
}
const tablePriv = new Map();
for (const r of (await db.query(`select c.relname, has_table_privilege('authenticated', c.oid, 'select') s, has_table_privilege('anon', c.oid, 'select') a from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m')`)).rows) tablePriv.set(r.relname, r);

const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) files.push(p); } };
walk(ROOT + '/src/app');
walk(ROOT + '/supabase/functions');

const problems = [];
const seen = { from: 0, rpc: 0 };
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const line = (idx) => src.slice(0, idx).split('\n').length;
  // .from('tabla') ... .select('a, b, c')   (sigue la cadena hasta ; o la siguiente .from)
  for (const m of src.matchAll(/\.from\('([a-z_]+)'\)/g)) {
    const table = m[1];
    if (['avatars', 'report-media', 'verification-docs', 'report-evidence'].includes(table)) continue; // storage
    seen.from++;
    const chainEnd = src.indexOf(';', m.index);
    const chain = src.slice(m.index, chainEnd === -1 ? m.index + 600 : chainEnd);
    if (/storage\s*\.\s*$/.test(src.slice(Math.max(0, m.index - 30), m.index))) continue;
    if (!cols.has(table)) { problems.push(`${rel}:${line(m.index)} tabla/vista inexistente: ${table}`); continue; }
    const c = cols.get(table);
    const priv = tablePriv.get(table);
    const colPriv = async (col) => (await db.query(`select has_column_privilege('authenticated', $1, $2, 'select') ok`, [`public.${table}`, col])).rows[0].ok;
    const sel = /\.select\(\s*'([^']*)'/.exec(chain) ?? /\.select\(\s*`([^`]*)`/.exec(chain);
    if (sel && sel[1].trim() !== '*' && sel[1].trim() !== '') {
      // quita relaciones embebidas tabla(...) y alias
      let list = sel[1].replace(/\s+/g, ' ');
      const embeds = [...list.matchAll(/([a-z_]+)(?:!\w+)?\s*\(([^()]*)\)/g)];
      for (const e of embeds) list = list.replace(e[0], '');
      for (const raw of list.split(',')) {
        const name = raw.trim().split(':').pop().trim().split('::')[0];
        if (!name || name === '*' || name.includes('(')) continue;
        if (!c.has(name)) problems.push(`${rel}:${line(m.index)} ${table} no tiene la columna "${name}"`);
        else if (!rel.startsWith('supabase/') && !(await colPriv(name))) problems.push(`${rel}:${line(m.index)} authenticated no puede leer ${table}.${name}`);
      }
      for (const e of embeds) {
        const other = e[1];
        if (!cols.has(other)) { problems.push(`${rel}:${line(m.index)} relación embebida inexistente: ${other}`); continue; }
        for (const raw of e[2].split(',')) { const n = raw.trim().split(':').pop().trim(); if (n && n !== '*' && !cols.get(other).has(n)) problems.push(`${rel}:${line(m.index)} ${other} (embebida) no tiene "${n}"`); }
      }
    }
    // filtros .eq('col' ...) .order('col') .is('col') .in('col') .gte etc
    for (const f of chain.matchAll(/\.(eq|neq|is|in|gte|lte|gt|lt|ilike|like|order|contains|overlaps|not|match)\(\s*'([a-z_]+)'/g)) {
      if (!c.has(f[2])) problems.push(`${rel}:${line(m.index)} ${table} filtra/ordena por columna inexistente "${f[2]}"`);
    }
    // insert/update/upsert con objeto literal: claves
    for (const w of chain.matchAll(/\.(insert|update|upsert)\(\s*\{([^}]*)\}/g)) {
      for (const k of w[2].matchAll(/(?:^|,)\s*([a-z_]+)\s*(?::|,|$)/g)) if (!c.has(k[1])) problems.push(`${rel}:${line(m.index)} ${w[1]} en ${table} con campo inexistente "${k[1]}"`);
    }
  }
  // .rpc('nombre', { a: ..., b: ... })
  for (const m of src.matchAll(/\.rpc\(\s*'([a-z_]+)'\s*(?:,\s*\{([^}]*)\})?/g)) {
    seen.rpc++;
    const name = m[1];
    const list = funcs.get(name);
    if (!list) { problems.push(`${rel}:${line(m.index)} RPC inexistente: ${name}`); continue; }
    const keys = m[2] ? [...m[2].replace(/\([^()]*\)/g, '').matchAll(/(?:^|,)\s*([a-z_]+)\s*(?::|,|$)/g)].map((k) => k[1]) : [];
    const fits = list.some((f) => keys.every((k) => f.names.includes(k)) && (f.required ?? f.names.length) <= keys.length + (m[2] === undefined ? 0 : 0) && f.names.slice(0, f.required ?? f.names.length).every((n) => keys.includes(n)));
    if (!fits) problems.push(`${rel}:${line(m.index)} RPC ${name}(${keys.join(', ')}) no coincide con ${list.map((f) => `(${f.names.join(', ')}; obligatorios ${f.required})`).join(' | ')}`);
    const e = exec.get(name);
    if (!rel.startsWith('supabase/') && e && !e.auth) problems.push(`${rel}:${line(m.index)} authenticated no puede ejecutar ${name}`);
  }
}
console.log(`Revisadas ${seen.from} consultas a tablas y ${seen.rpc} llamadas RPC en ${files.length} archivos.`);
console.log(problems.length ? problems.join('\n') : 'Sin problemas.');
