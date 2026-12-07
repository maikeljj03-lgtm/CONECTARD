// Corre las pruebas de una carpeta (cada archivo *.test.mjs por separado) y muestra un resumen.
// Uso: node tests/run.mjs supabase | functions | audit
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const group = process.argv[2] ?? 'supabase';
const dir = fileURLToPath(new URL(`./${group}/`, import.meta.url));
if (group === 'functions') {
  const built = spawnSync(process.execPath, [path.join(dir, 'build.mjs')], { stdio: 'inherit' });
  if (built.status !== 0) process.exit(built.status ?? 1);
}
const files = readdirSync(dir).filter((f) => f.endsWith('.test.mjs') || (group === 'audit' && f.endsWith('.mjs'))).sort();
let failed = 0;
for (const file of files) {
  const started = Date.now();
  const run = spawnSync(process.execPath, [path.join(dir, file)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  const lines = output.trim().split('\n');
  const summary = lines.reverse().find((l) => /pasan|TOTAL|bien|Sin problemas|OK|problema/i.test(l)) ?? '';
  const ok = run.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${file.padEnd(34)} ${summary.trim()} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  if (!ok) console.log(output.split('\n').filter((l) => /FALLA|Error|error/.test(l)).slice(0, 15).join('\n'));
}
console.log(failed ? `\n${failed} archivo(s) con fallas.` : `\nTodo bien: ${files.length} archivos.`);
process.exit(failed ? 1 : 0);
