import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const projectUrl = process.env.SUPABASE_URL?.replace(/\/$/, '');
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const outputRoot = path.resolve(process.argv[2] ?? 'supabase-storage-backup');

if (!projectUrl || !serviceKey) {
  console.error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}

const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };

async function api(pathname, init = {}) {
  const response = await fetch(`${projectUrl}${pathname}`, { ...init, headers: { ...headers, ...init.headers } });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 400);
    throw new Error(`Supabase Storage respondió ${response.status}: ${detail}`);
  }
  return response;
}

function safeDestination(bucket, objectPath) {
  const destination = path.resolve(outputRoot, bucket, ...objectPath.split('/'));
  if (destination !== outputRoot && !destination.startsWith(`${outputRoot}${path.sep}`)) {
    throw new Error('Storage devolvió una ruta de archivo no válida.');
  }
  return destination;
}

async function downloadBucket(bucket, objects) {
  const stack = [''];
  let downloaded = 0;

  while (stack.length) {
    const prefix = stack.pop();
    for (let offset = 0; ; offset += 100) {
      const response = await api(`/storage/v1/object/list/${encodeURIComponent(bucket.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix, limit: 100, offset, sortBy: { column: 'name', order: 'asc' } }),
      });
      const entries = await response.json();
      if (!Array.isArray(entries)) throw new Error(`Supabase no devolvió la lista del bucket ${bucket.id}.`);

      for (const entry of entries) {
        if (typeof entry.name !== 'string' || !entry.name || entry.name === '.' || entry.name === '..' || entry.name.includes('/')) {
          throw new Error(`Supabase devolvió una ruta inválida en ${bucket.id}.`);
        }
        const objectPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.id === null || entry.metadata === null) {
          stack.push(objectPath);
          continue;
        }

        const object = await api(`/storage/v1/object/${encodeURIComponent(bucket.id)}/${objectPath.split('/').map(encodeURIComponent).join('/')}`);
        const destination = safeDestination(bucket.id, objectPath);
        await mkdir(path.dirname(destination), { recursive: true });
        await pipeline(Readable.fromWeb(object.body), createWriteStream(destination, { flags: 'w' }));
        objects.push({ bucket: bucket.id, path: objectPath, contentType: entry.metadata?.mimetype ?? 'application/octet-stream' });
        downloaded++;
        if (downloaded % 100 === 0) console.log(`${bucket.id}: ${downloaded} archivos guardados`);
      }

      if (entries.length < 100) break;
    }
  }

  return downloaded;
}

await mkdir(outputRoot, { recursive: true });
const bucketResponse = await api('/storage/v1/bucket');
const buckets = await bucketResponse.json();
if (!Array.isArray(buckets)) throw new Error('Supabase no devolvió la lista de buckets.');

const manifest = { createdAt: new Date().toISOString(), buckets: [], objects: [], objectCount: 0 };
for (const bucket of buckets) {
  if (typeof bucket.id !== 'string' || !bucket.id) throw new Error('Supabase devolvió un bucket sin identificador.');
  const objects = [];
  const count = await downloadBucket(bucket, objects);
  manifest.buckets.push({ id: bucket.id, name: bucket.name, public: bucket.public, fileSizeLimit: bucket.file_size_limit, allowedMimeTypes: bucket.allowed_mime_types, objectCount: count });
  manifest.objects.push(...objects);
  manifest.objectCount += count;
  console.log(`${bucket.id}: ${count} archivos`);
}

await writeFile(path.join(outputRoot, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'w' });
console.log(`Copia de Storage completada: ${manifest.objectCount} archivos en ${manifest.buckets.length} buckets.`);
