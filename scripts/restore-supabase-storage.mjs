import { readFile } from 'node:fs/promises';
import path from 'node:path';

const projectUrl = process.env.SUPABASE_URL?.replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const backupRoot = path.resolve(process.argv[2] ?? 'storage-backup');

if (!projectUrl || !serviceKey) {
  console.error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}

const manifest = JSON.parse(await readFile(path.join(backupRoot, 'manifest.json'), 'utf8'));
if (!Array.isArray(manifest.objects) || !Array.isArray(manifest.buckets)) {
  throw new Error('El manifiesto de la copia de Storage no es válido.');
}

const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
for (const object of manifest.objects) {
  if (typeof object.bucket !== 'string' || typeof object.path !== 'string' || object.path.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('El manifiesto contiene una ruta inválida.');
  }
  const source = path.resolve(backupRoot, object.bucket, ...object.path.split('/'));
  if (!source.startsWith(`${backupRoot}${path.sep}`)) throw new Error('La ruta de Storage escapa el directorio de la copia.');

  const response = await fetch(
    `${projectUrl}/storage/v1/object/${encodeURIComponent(object.bucket)}/${object.path.split('/').map(encodeURIComponent).join('/')}`,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': object.contentType || 'application/octet-stream', 'x-upsert': 'true' },
      body: await readFile(source),
    },
  );
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 400);
    throw new Error(`No se pudo restaurar ${object.bucket}/${object.path} (${response.status}): ${detail}`);
  }
}

console.log(`Storage restaurado: ${manifest.objectCount} objetos en ${manifest.buckets.length} buckets.`);
