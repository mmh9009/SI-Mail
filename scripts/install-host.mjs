// Installs the mail engine for the current user and registers it with Chromium browsers.
// The engine is copied out of the repo because browsers may lack permission to read ~/Documents on macOS.
import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = 'com.si.mail';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const uninstall = process.argv.includes('--uninstall');
const { SI_MAIL_INSTALL_DIR, SI_MAIL_MANIFEST_DIR } = process.env; // used by the e2e test
const os = platform();
const home = homedir();

const base = SI_MAIL_INSTALL_DIR ?? (os === 'darwin' ? join(home, 'Library/Application Support/SI-Mail')
  : os === 'win32' ? join(process.env.LOCALAPPDATA, 'SI-Mail') : join(process.env.XDG_DATA_HOME ?? join(home, '.local/share'), 'si-mail'));
const engineDir = join(base, 'engine');

const mac = join(home, 'Library/Application Support');
const linux = join(home, '.config');
/** [browser profile root, manifest directory] — only browsers that are present get a manifest. */
const browsers = os === 'darwin'
  ? ['Google/Chrome', 'Chromium', 'Microsoft Edge', 'BraveSoftware/Brave-Browser', 'Vivaldi', 'Arc/User Data'].map((b) => join(mac, b))
  : ['google-chrome', 'chromium', 'microsoft-edge', 'BraveSoftware/Brave-Browser', 'vivaldi'].map((b) => join(linux, b));
const manifestDirs = SI_MAIL_MANIFEST_DIR ? [SI_MAIL_MANIFEST_DIR] : browsers.filter(existsSync).map((b) => join(b, 'NativeMessagingHosts'));
const winKeys = ['Google\\Chrome', 'Microsoft\\Edge', 'BraveSoftware\\Brave-Browser', 'Chromium'].map((b) => `HKCU\\Software\\${b}\\NativeMessagingHosts\\${HOST}`);

if (uninstall) {
  if (os === 'win32') for (const k of winKeys) try { execFileSync('reg', ['delete', k, '/f'], { stdio: 'ignore' }); } catch { /* not registered */ }
  else for (const d of manifestDirs) await rm(join(d, `${HOST}.json`), { force: true });
  await rm(engineDir, { recursive: true, force: true });
  await rm(join(base, 'extension'), { recursive: true, force: true });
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

// Browsers start the host with a minimal PATH, so the launcher uses this Node's absolute path.
const launcher = join(engineDir, os === 'win32' ? 'launch.bat' : 'launch.sh');
await writeFile(launcher, os === 'win32'
  ? `@echo off\r\n"${process.execPath}" "%~dp0engine.mjs"\r\n`
  : `#!/bin/sh\nexec "${process.execPath}" "${join(engineDir, 'engine.mjs')}"\n`);
await chmod(launcher, 0o755);

const { extensionId } = JSON.parse(await readFile(join(root, 'extension/id.json'), 'utf8'));
const manifest = JSON.stringify({
  name: HOST, description: 'SI-Mail engine', path: launcher, type: 'stdio',
  allowed_origins: [`chrome-extension://${extensionId}/`],
}, null, 2);

if (os === 'win32') {
  const file = join(base, `${HOST}.json`);
  await writeFile(file, manifest);
  for (const k of winKeys) execFileSync('reg', ['add', k, '/ve', '/t', 'REG_SZ', '/d', file, '/f'], { stdio: 'ignore' });
} else {
  for (const d of manifestDirs) { await mkdir(d, { recursive: true }); await writeFile(join(d, `${HOST}.json`), manifest); }
}
console.log(`Engine installed: ${engineDir}`);
console.log(os === 'win32' ? 'Registered with Chrome, Edge, Brave and Chromium.' : `Registered in:\n${manifestDirs.map((d) => `  ${d}`).join('\n') || '  (no supported browser found)'}`);
console.log(`Extension id: ${extensionId}\nLoad this folder in chrome://extensions → Load unpacked:\n  ${extensionDir}`);
