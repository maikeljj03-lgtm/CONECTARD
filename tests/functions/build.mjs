import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');
const fn = ROOT + '/supabase/functions';
const alias = { name: 'npm', setup(b) { b.onResolve({ filter: /^npm:/ }, (a) => ({ path: a.path.replace(/^npm:/, '').replace(/@\d+$/, ''), external: true })); } };
for (const [name, entry] of [['classify', 'classify-report-photo'], ['chat', 'assistant-chat'], ['gemini', '_shared/gemini'], ['ai', '_shared/conectard-ai'], ['digest', 'weekly-digest'], ['digestlib', '_shared/digest'], ['webpush', '_shared/webpush'], ['sendpush', 'send-push'], ['publicapi', 'public-api'], ['opendata', '_shared/open-data'], ['verifmail', 'verification-mail']]) {
  await build({ entryPoints: [`${fn}/${entry}${entry.startsWith('_') ? '.ts' : '/index.ts'}`], bundle: true, format: 'esm', platform: 'node', outfile: `${ROOT}/tests/functions/.dist/${name}.mjs`, plugins: [alias], logLevel: 'error' });
}
console.log('build ok');
