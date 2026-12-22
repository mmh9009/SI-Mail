// Builds the double-click installer from dist/ (run "npm run build" first):
//   node installer/build.mjs            on macOS   → dist/installer/SI-Mail-Mac.pkg
//   node installer/build.mjs            on Windows → dist/installer/SI-Mail-Windows.exe (needs Inno Setup 6)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE = 'v24.24.0';
process.chdir(join(dirname(fileURLToPath(import.meta.url)), '..'));
const win = process.platform === 'win32';
if (!win && process.platform !== 'darwin') throw new Error('Build the Mac installer on macOS and the Windows installer on Windows.');
const json = async (f) => JSON.parse(await readFile(f, 'utf8'));
const { version } = await json('package.json');
if ((await json('dist/extension/manifest.json')).version !== version) throw new Error('dist/ was built from another version. Run "npm run build".');

const out = 'dist/installer', payload = `${out}/payload`, cache = `${out}/cache`;
await rm(payload, { recursive: true, force: true });
await mkdir(`${payload}/runtime`, { recursive: true });
await mkdir(cache, { recursive: true });

/** Downloads once and refuses anything that differs from the expected hash. */
async function download(url, name, algorithm, expected, encoding) {
  const file = `${cache}/${name}`;
  const good = (data) => createHash(algorithm).update(data).digest(encoding) === expected;
  if (existsSync(file) && good(await readFile(file))) return file;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const data = Buffer.from(await r.arrayBuffer());
  if (!good(data)) throw new Error(`${url} does not match its published hash`);
  await writeFile(file, data);
  return file;
}
const text = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.text(); };
// Relative paths only: GNU tar on Windows reads "C:" as a remote host.
const untar = (file, dir, ...rest) => execFileSync('tar', ['-xzf', file, '-C', dir, ...rest]);

// ---------- Engine, extension, registration ----------
await cp('dist/extension', `${payload}/extension`, { recursive: true, filter: (f) => !f.endsWith('.DS_Store') });
await cp('scripts/register.mjs', `${payload}/register.mjs`);
await cp('installer/guide.html', `${payload}/guide.html`);
await cp('extension/id.json', `${payload}/installed.json`);
await cp('LICENSE', `${payload}/LICENSE.txt`);
const napi = `${payload}/engine/node_modules/@napi-rs`;
await mkdir(napi, { recursive: true });
await cp('dist/engine/engine.mjs', `${payload}/engine/engine.mjs`);
const lock = (await json('package-lock.json')).packages;
for (const name of ['keyring', ...(win ? ['keyring-win32-x64-msvc'] : ['keyring-darwin-arm64', 'keyring-darwin-x64'])]) {
  const { resolved, integrity } = lock[`node_modules/@napi-rs/${name}`];
  const [algorithm, hash] = integrity.split(/-(.*)/s);
  const file = await download(resolved, `${name}.tgz`, algorithm, hash, 'base64');
  await mkdir(`${napi}/${name}`);
  untar(file, `${napi}/${name}`, '--strip-components=1');
}

// ---------- Node runtime ----------
const site = `https://nodejs.org/dist/${NODE}`;
const sums = Object.fromEntries((await text(`${site}/SHASUMS256.txt`)).trim().split('\n').map((l) => l.trim().split(/\s+/).reverse()));
const node = (path) => { if (!sums[path]) throw new Error(`${path} is not published for Node ${NODE}`); return download(`${site}/${path}`, path.replaceAll('/', '-'), 'sha256', sums[path], 'hex'); };
await writeFile(`${payload}/runtime/LICENSE.txt`, await text(`https://raw.githubusercontent.com/nodejs/node/${NODE}/LICENSE`));
if (win) await cp(await node('win-x64/node.exe'), `${payload}/runtime/node.exe`);
else for (const arch of ['arm64', 'x64']) {
  const dir = `node-${NODE}-darwin-${arch}`;
  untar(await node(`${dir}.tar.gz`), cache, `${dir}/bin/node`);
  await cp(`${cache}/${dir}/bin/node`, `${payload}/runtime/node-${arch}`);
  await chmod(`${payload}/runtime/node-${arch}`, 0o755);
}

// ---------- Package ----------
if (win) {
  // An .ico file is a small index in front of ordinary PNG files.
  const images = await Promise.all([16, 32, 48, 128].map(async (size) => ({ size, png: await readFile(`extension/public/icons/icon${size}.png`) })));
  const head = Buffer.alloc(6 + images.length * 16);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(({ size, png }, i) => {
    const o = 6 + i * 16;
    head[o] = head[o + 1] = size;
    head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(png.length, o + 8); head.writeUInt32LE(at, o + 12);
    at += png.length;
  });
  await writeFile(`${payload}/icon.ico`, Buffer.concat([head, ...images.map((x) => x.png)]));
  const iscc = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]
    .filter(Boolean).map((d) => join(d, 'Inno Setup 6', 'ISCC.exe')).find(existsSync);
  if (!iscc) throw new Error('Inno Setup 6 is not installed: https://jrsoftware.org/isdl.php');
  execFileSync(iscc, ['/Qp', `/DAppVersion=${version}`, 'installer\\windows.iss'], { stdio: 'inherit' });
} else {
  await Promise.all(['preinstall', 'postinstall'].map((f) => chmod(`installer/mac/${f}`, 0o755)));
  execFileSync('pkgbuild', ['--root', payload, '--identifier', 'com.si.mail', '--version', version, '--scripts', 'installer/mac',
    '--install-location', '/Library/Application Support/SI-Mail', `${out}/engine.pkg`], { stdio: 'inherit' });
  const resources = `${out}/resources`;
  await rm(resources, { recursive: true, force: true });
  await mkdir(resources);
  await cp('installer/conclusion.html', `${resources}/conclusion.html`);
  // Installs into the user's own home, so macOS does not ask for an administrator password.
  await writeFile(`${out}/distribution.xml`, `<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
  <title>SI-Mail</title>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
  <allowed-os-versions><os-version min="13.5"/></allowed-os-versions>
  <conclusion file="conclusion.html" mime-type="text/html"/>
  <choices-outline><line choice="default"/></choices-outline>
  <choice id="default" title="SI-Mail"><pkg-ref id="com.si.mail"/></choice>
  <pkg-ref id="com.si.mail" version="${version}" auth="none">engine.pkg</pkg-ref>
</installer-gui-script>
`);
  execFileSync('productbuild', ['--distribution', `${out}/distribution.xml`, '--package-path', out, '--resources', resources, `${out}/SI-Mail-Mac.pkg`], { stdio: 'inherit' });
}
console.log(`Ready: ${out}/${win ? 'SI-Mail-Windows.exe' : 'SI-Mail-Mac.pkg'}`);
