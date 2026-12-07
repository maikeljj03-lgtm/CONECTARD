import { execSync } from 'node:child_process';
import { cp } from 'node:fs/promises';
import path from 'node:path';

const platformPaths = {
  android: path.join('android', 'app', 'src', 'main', 'assets', 'public'),
  ios: path.join('ios', 'App', 'App', 'public'),
};
const requestedPlatforms = process.argv.slice(2);

if (requestedPlatforms.some((platform) => !Object.hasOwn(platformPaths, platform))) {
  console.error('Uso: node scripts/cap-sync.mjs [android|ios]');
  process.exit(1);
}

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
let output;

try {
  output = execSync([npx, 'cap', 'sync', ...requestedPlatforms].join(' '), {
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'pipe'],
  });
} catch (error) {
  if (error.stdout) process.stdout.write(error.stdout);
  if (error.stderr) process.stderr.write(error.stderr);
  throw error;
}

process.stdout.write(output);

const failedCopies = Object.keys(platformPaths).filter(
  (platform) =>
    (!requestedPlatforms.length || requestedPlatforms.includes(platform)) &&
    output.includes(`copy ${platform} - failed`),
);

for (const platform of failedCopies) {
  await cp('www', platformPaths[platform], { recursive: true, force: true });
  console.warn(
    `Capacitor no pudo reemplazar los recursos de ${platform}; se copiaron incrementalmente por un bloqueo del sistema de archivos.`,
  );
}
