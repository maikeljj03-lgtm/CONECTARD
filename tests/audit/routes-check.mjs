// Revisa que cada enlace (routerLink, navigate, navigateByUrl, enlaces de notificaciones en SQL y de correos)
// lleve a una ruta que existe; y que cada clave de traducción t('...') exista en messages.ts.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else files.push(p.replace(/\\/g, '/')); } };
walk(`${ROOT}/src/app`);

// 1) Rutas: arma el árbol desde app-routing (loadChildren) y cada *-routing.module.ts
const routingFiles = files.filter((f) => f.endsWith('routing.module.ts'));
const read = (f) => readFileSync(f, 'utf8');
const app = read(`${ROOT}/src/app/app-routing.module.ts`);
const prefixes = {}; // módulo → prefijo
for (const m of app.matchAll(/path:\s*'([^']*)'[^\n]*?loadChildren:\s*\(\)\s*=>\s*import\('([^']+)'\)/g)) {
  const dir = path.posix.dirname(m[2]).replace('./', '');
  (prefixes[dir] ??= []).push(m[1]);
}
const patterns = [];
const addRoutes = (src, prefix) => {
  for (const m of src.matchAll(/path:\s*'([^']*)'/g)) {
    const full = ('/' + [prefix, m[1]].filter(Boolean).join('/')).replace(/\/+/g, '/').replace(/\/$/, '') || '/';
    patterns.push(full);
  }
};
addRoutes(app, '');
for (const f of routingFiles) {
  if (f.endsWith('app-routing.module.ts')) continue;
  const dir = path.posix.dirname(f.replace(`${ROOT}/src/app/`, ''));
  const list = prefixes[dir];
  if (!list) { console.log('(sin prefijo conocido)', f); continue; }
  for (const prefix of list) addRoutes(read(f), prefix);
}
const regexes = [...new Set(patterns)].map((p) => ({ p, re: new RegExp('^' + p.replace(/:[a-zA-Z]+/g, '[^/]+').replace(/\*\*/g, '.*') + '$') }));
const routeOk = (url) => {
  const clean = url.split(/[?#]/)[0].replace(/\/$/, '') || '/';
  return regexes.some(({ re }) => re.test(clean));
};

const problems = [];
const check = (url, where) => {
  if (!url.startsWith('/') || url.startsWith('//')) return;
  const sample = url.replace(/\$\{[^}]+\}/g, 'X').replace(/\{\{[^}]+\}\}/g, 'X').replace(/'\s*\+\s*[^+]+\+\s*'/g, 'X');
  if (!routeOk(sample)) problems.push(`${where}: no existe la ruta ${url}`);
};
for (const f of files.filter((x) => x.endsWith('.html') || (x.endsWith('.ts') && !x.endsWith('.spec.ts')))) {
  const src = read(f);
  const rel = f.replace(ROOT + '/', '');
  for (const m of src.matchAll(/routerLink="(\/[^"]*)"/g)) check(m[1], rel);
  for (const m of src.matchAll(/\[routerLink\]="'(\/[^']*)'/g)) check(m[1], rel);
  for (const m of src.matchAll(/\[routerLink\]="\[\s*'(\/[^']*)'/g)) check(m[1], rel);
  for (const m of src.matchAll(/navigate(?:ByUrl)?\(\s*\[?\s*'(\/[^']*)'/g)) check(m[1], rel);
  for (const m of src.matchAll(/navigate(?:ByUrl)?\(\s*`(\/[^`]*)`/g)) check(m[1], rel);
  for (const m of src.matchAll(/(?:link|route|url|href):\s*'(\/[a-z][^']*)'/g)) check(m[1], rel);
}
// Enlaces de notificaciones creados por la base de datos
for (const f of readdirSync(`${ROOT}/supabase/migrations`)) {
  const src = read(`${ROOT}/supabase/migrations/${f}`);
  for (const m of src.matchAll(/'(\/(?:reportes|jornadas|perfil|admin|gestion|notificaciones|ranking|explorar|inicio|verificacion|ajustes)[^']*)'/g)) check(m[1].replace(/\s*\|\|.*$/, ''), `migración ${f}`);
  for (const m of src.matchAll(/'(\/[a-z]+\/)'\s*\|\|/g)) check(m[1] + 'X', `migración ${f}`);
}
// Funciones (correos y avisos)
for (const f of ['supabase/functions/weekly-digest/index.ts', 'supabase/functions/_shared/digest.ts', 'supabase/functions/send-push/index.ts', 'supabase/functions/_shared/conectard-ai.ts']) {
  const src = read(`${ROOT}/${f}`);
  for (const m of src.matchAll(/'(\/(?:reportes|jornadas|perfil|notificaciones|inicio|explorar|ranking)[^' ]*)'/g)) check(m[1], f);
  for (const m of src.matchAll(/\/(reportes\/nuevo|reportes\/mios|explorar|jornadas|ranking|notificaciones|perfil|gestion)\b/g)) check('/' + m[1], f);
}

// 2) Claves de traducción
const messages = read(`${ROOT}/src/app/core/i18n/messages.ts`);
const keys = new Set([...messages.matchAll(/^\s*'([a-zA-Z0-9_.]+)':/gm)].map((m) => m[1]));
for (const f of files.filter((x) => (x.endsWith('.html') || x.endsWith('.ts')) && !x.endsWith('.spec.ts'))) {
  const src = read(f);
  const rel = f.replace(ROOT + '/', '');
  for (const m of src.matchAll(/(?:\bt\(\s*|'\s*\|\s*t\b)/g)) void m;
  for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_.]+)'/g)) if (!keys.has(m[1])) problems.push(`${rel}: falta la traducción "${m[1]}"`);
  for (const m of src.matchAll(/'([a-zA-Z0-9_.]+)'\s*\|\s*t\b/g)) if (!keys.has(m[1])) problems.push(`${rel}: falta la traducción "${m[1]}"`);
}
console.log(`Rutas conocidas: ${regexes.length}. Claves de traducción: ${keys.size}.`);
console.log(problems.length ? [...new Set(problems)].join('\n') : 'Sin problemas.');
console.log('\nRutas:', [...new Set(patterns)].join('  '));
