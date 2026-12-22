// Installs the mail engine for the current user from a source checkout, and registers it with Chromium browsers.
// The engine is copied out of the repo because browsers may lack permission to read ~/Documents on macOS.
import { cp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { base, register, unregister } from './register.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const engineDir = join(base, 'engine');

if (process.argv.includes('--uninstall')) {
  await unregister();
  console.log(`Engine removed. Account settings are kept in: ${base}`);
  process.exit(0);
}

const bundle = join(root, 'dist/engine/engine.mjs');
if (!existsSync(bundle)) { console.error('Run "npm run build" first.'); process.exit(1); }

// Next to the engine, so an update can replace both together.
const extensionDir = join(base, 'extension');
await rm(extensionDir, { recursive: true, force: true });
await mkdir(base, { recursive: true });
await cp(join(root, 'dist/extension'), extensionDir, { recursive: true });

await rm(engineDir, { recursive: true, force: true });
await mkdir(join(engineDir, 'node_modules/@napi-rs'), { recursive: true });
await cp(bundle, join(engineDir, 'engine.mjs'));
const napi = join(root, 'node_modules/@napi-rs');
for (const d of await readdir(napi)) if (d.startsWith('keyring')) await cp(join(napi, d), join(engineDir, 'node_modules/@napi-rs', d), { recursive: true });

const { extensionId } = JSON.parse(await readFile(join(root, 'extension/id.json'), 'utf8'));
const places = await register(extensionId, process.execPath);
console.log(`Engine installed: ${engineDir}`);
console.log(`Registered in:\n${places.map((d) => `  ${d}`).join('\n')}`);
console.log(`Extension id: ${extensionId}\nLoad this folder in chrome://extensions → Load unpacked:\n  ${extensionDir}`);
