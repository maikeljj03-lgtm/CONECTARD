// RF-34: genera las claves VAPID de los avisos con la app cerrada y las guarda como secretos de Supabase.
// Uso (una sola vez, con la CLI de Supabase enlazada al proyecto):  npm.cmd run push:setup
// La clave privada nunca se muestra ni se guarda en archivos: va directo a los secretos del proyecto.
// Si ya existen, no las cambia (cambiarlas desactivaría los avisos de todos los dispositivos);
// para forzarlo: npm.cmd run push:setup -- --force
import { spawnSync } from 'node:child_process';
import { createECDH } from 'node:crypto';

const force = process.argv.includes('--force');
const subjectArg = process.argv.find((arg) => arg.startsWith('--subject='));
const subject = subjectArg ? subjectArg.slice('--subject='.length) : 'mailto:soporte@conectard.do';
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const run = (args, interactive = false) =>
  spawnSync(npx, ['supabase', ...args], { encoding: 'utf8', shell: process.platform === 'win32', stdio: interactive ? 'inherit' : 'pipe' });

const list = run(['secrets', 'list']);
if (list.status !== 0) {
  console.error('No se pudo leer los secretos del proyecto. Revisa que hiciste "npx.cmd supabase login" y "npx.cmd supabase link".');
  console.error(list.stderr || list.stdout);
  process.exit(1);
}
if (/VAPID_PRIVATE_KEY/.test(list.stdout) && !force) {
  console.log('Las claves de los avisos ya están configuradas. No se cambiaron.');
  process.exit(0);
}

const ecdh = createECDH('prime256v1');
ecdh.generateKeys();
const publicKey = ecdh.getPublicKey().toString('base64url');
const rawPrivate = ecdh.getPrivateKey();
const privateKey = Buffer.concat([Buffer.alloc(32 - rawPrivate.length), rawPrivate]).toString('base64url');

// Interactivo: si la CLI pide confirmar, la persona responde en la terminal.
const set = run(['secrets', 'set', `VAPID_PUBLIC_KEY=${publicKey}`, `VAPID_PRIVATE_KEY=${privateKey}`, `VAPID_SUBJECT=${subject}`], true);
if (set.status !== 0) {
  console.error('No se pudieron guardar las claves en Supabase.');
  process.exit(1);
}
console.log('Listo: claves de los avisos guardadas en Supabase.');
console.log(`Clave pública: ${publicKey}`);
console.log('Ahora publica la función:  npx.cmd supabase functions deploy send-push --no-verify-jwt --use-api');
