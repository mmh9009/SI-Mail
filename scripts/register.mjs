// Registers the installed engine with Chromium browsers for the current user.
// Used by install-host.mjs, and shipped inside the Mac and Windows installers, where it runs as:
//   runtime/node register.mjs             register and write the guide page
//   runtime/node register.mjs --open      show the guide and the extension folder
//   runtime/node register.mjs --uninstall
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOST = 'com.si.mail';
const os = platform();
const home = homedir();
const { SI_MAIL_INSTALL_DIR, SI_MAIL_MANIFEST_DIR } = process.env; // used by the tests

export const base = SI_MAIL_INSTALL_DIR ?? (os === 'darwin' ? join(home, 'Library/Application Support/SI-Mail')
  : os === 'win32' ? join(process.env.LOCALAPPDATA, 'SI-Mail') : join(process.env.XDG_DATA_HOME ?? join(home, '.local/share'), 'si-mail'));

const profiles = os === 'darwin'
  ? ['Google/Chrome', 'Chromium', 'Microsoft Edge', 'BraveSoftware/Brave-Browser', 'Vivaldi', 'Arc/User Data'].map((b) => join(home, 'Library/Application Support', b))
  : ['google-chrome', 'chromium', 'microsoft-edge', 'BraveSoftware/Brave-Browser', 'vivaldi'].map((b) => join(home, '.config', b));
/** Browsers that are present, and always Chrome (first), which may be installed later. */
const manifestDirs = SI_MAIL_MANIFEST_DIR ? [SI_MAIL_MANIFEST_DIR] : profiles.filter((b, i) => i === 0 || existsSync(b)).map((b) => join(b, 'NativeMessagingHosts'));
const winKeys = ['Google\\Chrome', 'Microsoft\\Edge', 'BraveSoftware\\Brave-Browser', 'Chromium'].map((b) => `HKCU\\Software\\${b}\\NativeMessagingHosts\\${HOST}`);

/** `node`: absolute path of the Node to use; by default the one bundled in <base>/runtime. */
export async function register(extensionId, node) {
  const engine = join(base, 'engine');
  const launcher = join(engine, os === 'win32' ? 'launch.bat' : 'launch.sh');
  // Browsers start the host with a minimal PATH. The bundled runtime is found relative to the launcher:
  // cmd.exe would misread a user name with Arabic letters written inside a .bat file.
  await writeFile(launcher, os === 'win32'
    ? `@echo off\r\n"${node ?? '%~dp0..\\runtime\\node.exe'}" "%~dp0engine.mjs"\r\n`
    : `#!/bin/sh\ndir="$(cd "$(dirname "$0")" && pwd)"\nexec "${node ?? '$dir/../runtime/node'}" "$dir/engine.mjs"\n`);
  await chmod(launcher, 0o755);
  const manifest = JSON.stringify({
    name: HOST, description: 'SI-Mail engine', path: launcher, type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  }, null, 2);
  if (os === 'win32') {
    const file = join(base, `${HOST}.json`);
    await writeFile(file, manifest);
    for (const k of winKeys) execFileSync('reg', ['add', k, '/ve', '/t', 'REG_SZ', '/d', file, '/f'], { stdio: 'ignore' });
    return winKeys;
  }
  for (const d of manifestDirs) { await mkdir(d, { recursive: true }); await writeFile(join(d, `${HOST}.json`), manifest); }
  return manifestDirs;
}

/** Accounts and settings (config.json) stay. */
export async function unregister() {
  if (os === 'win32') for (const k of winKeys) try { execFileSync('reg', ['delete', k, '/f'], { stdio: 'ignore' }); } catch { /* not registered */ }
  else for (const d of manifestDirs) await rm(join(d, `${HOST}.json`), { force: true });
  // On Windows this script runs on the bundled runtime, so its uninstaller removes the files afterwards.
  if (os === 'win32' && process.execPath.startsWith(base)) return;
  for (const f of ['engine', 'extension', 'runtime', 'register.mjs', 'guide.html', 'installed.json', `${HOST}.json`]) await rm(join(base, f), { recursive: true, force: true });
}

const run = (file, args, options) => new Promise((done) => {
  const p = spawn(file, args, { stdio: 'ignore', detached: true, ...options });
  p.on('error', () => done(false));
  if (os === 'win32') { p.unref(); p.on('spawn', () => done(true)); } else p.on('exit', (code) => done(code === 0));
});

/** Shows the guide in a browser that can load the extension, then the folder on top of it, ready to drag. */
async function open() {
  const guide = pathToFileURL(join(base, 'guide.html')).href;
  const extension = join(base, 'extension');
  if (os === 'win32') {
    const find = (exe) => {
      for (const root of ['HKCU', 'HKLM']) try {
        const out = execFileSync('reg', ['query', `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exe}`, '/ve'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
        const path = /REG_SZ\s+"?([^"\r\n]+\.exe)/i.exec(out)?.[1];
        if (path && existsSync(path)) return path;
      } catch { /* not installed */ }
      return null;
    };
    const browser = find('chrome.exe') ?? find('msedge.exe') ?? find('brave.exe');
    if (browser) await run(browser, [guide]); else await run('explorer.exe', [guide]);
    await sleep(2500);
    await run('explorer.exe', [`/select,"${extension}"`], { windowsVerbatimArguments: true });
    return;
  }
  let shown = false;
  for (const id of ['com.google.Chrome', 'com.microsoft.edgemac', 'com.brave.Browser']) if (shown = await run('/usr/bin/open', ['-b', id, guide])) break;
  if (!shown) await run('/usr/bin/open', [guide]);
  await sleep(2500);
  await run('/usr/bin/open', ['-R', extension]);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const here = dirname(fileURLToPath(import.meta.url));
  if (process.argv.includes('--uninstall')) await unregister();
  else if (process.argv.includes('--open')) await open();
  else {
    const { extensionId } = JSON.parse(await readFile(join(here, 'installed.json'), 'utf8'));
    const guide = await readFile(join(here, 'guide.html'), 'utf8');
    // The path goes into a script block: "<" must not be able to close it.
    await writeFile(join(base, 'guide.html'), guide.replace(/const FOLDER = .*;/, () => `const FOLDER = ${JSON.stringify(join(base, 'extension')).replaceAll('<', '\\u003c')};`));
    await register(extensionId);
  }
}
