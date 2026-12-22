// Checks a real installation the way a browser uses it. Runs on GitHub's machines after the installer:
//   node installer/smoke.mjs [--upgraded | --removed]
// It writes to the current user's SI-Mail settings, so do not run it on a computer with real accounts.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const win = process.platform === 'win32';
const support = join(homedir(), 'Library/Application Support');
const base = win ? join(process.env.LOCALAPPDATA, 'SI-Mail') : join(support, 'SI-Mail');
const settings = join(base, 'config.json');
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const { extensionId } = JSON.parse(await readFile('extension/id.json', 'utf8'));
const query = () => execFileSync('reg', ['query', 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.si.mail', '/ve'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
const macManifest = join(support, 'Google/Chrome/NativeMessagingHosts/com.si.mail.json');
const ok = (s) => console.log(`ok  ${s}`);

async function main() {
  if (process.argv.includes('--removed')) {
    if (win) assert.throws(query, 'still registered'); else assert.ok(!existsSync(macManifest), 'still registered');
    for (const d of ['engine', 'extension', 'runtime']) assert.ok(!existsSync(join(base, d)), `${d} is still there`);
    assert.ok(existsSync(settings), 'the settings were deleted');
    return ok('removed; settings kept');
  }
  if (process.argv.includes('--upgraded')) {
    assert.equal(JSON.parse(await readFile(settings, 'utf8')).ai.active, 'gemini', 'the settings were lost');
    assert.ok(!existsSync(join(base, 'extension/stale.txt')), 'files of the previous version are still there');
    ok('reinstalled over the previous version; settings kept');
  }

  // Exactly what the browser reads.
  const manifestPath = win ? /REG_SZ\s+(.+?)\r?\n/.exec(query())[1] : macManifest;
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${extensionId}/`]);
  assert.ok((await readFile(join(base, 'guide.html'), 'utf8')).includes(JSON.stringify(join(base, 'extension'))), 'the guide does not name the folder');
  if (!win) assert.deepEqual((await import('node:fs')).readdirSync(join(base, 'runtime')).sort(), ['LICENSE.txt', 'node']);
  ok(`registered: ${manifest.path}`);

  // A PATH without Node proves that the bundled one is used.
  const env = { ...process.env, PATH: win ? `${process.env.SystemRoot}\\System32` : '/usr/bin:/bin' };
  delete env.Path;
  const host = win ? spawn(process.env.ComSpec, ['/d', '/c', `"${manifest.path}"`], { env, windowsVerbatimArguments: true }) : spawn(manifest.path, { env });
  let errors = '', buffer = Buffer.alloc(0);
  const waiting = new Map();
  host.stderr.on('data', (d) => { errors += d; });
  host.stdout.on('data', (d) => {
    buffer = Buffer.concat([buffer, d]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const n = buffer.readUInt32LE(0);
      const m = JSON.parse(buffer.subarray(4, 4 + n));
      buffer = buffer.subarray(4 + n);
      waiting.get(m.id)?.(m);
    }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = crypto.randomUUID(), body = Buffer.from(JSON.stringify({ id, method, params })), head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    const timer = setTimeout(() => reject(new Error(`${method}: no answer. ${errors}`)), 30_000);
    waiting.set(id, (m) => { clearTimeout(timer); if (m.ok) resolve(m.result); else reject(new Error(`${method}: ${m.error.message}`)); });
    host.stdin.write(Buffer.concat([head, body]));
  });
  const info = await call('engine.info');
  assert.equal(info.version, version);
  assert.equal(info.extensionDir, join(base, 'extension'));
  assert.equal(info.extensionVersion, version);
  ok(`engine ${info.version} answers`);

  const { active: _, providers, ...rest } = await call('ai.settings');
  await call('ai.save', { settings: { ...rest, active: 'gemini', providers }, keys: { gemini: 'not-a-real-key' } });
  const saved = await call('ai.settings');
  assert.equal(saved.active, 'gemini');
  assert.ok(JSON.stringify(saved).includes('true'), 'the key was not stored');
  assert.ok(!(await readFile(settings, 'utf8')).includes('not-a-real-key'), 'the key is in the settings file');
  await call('ai.save', { settings: { ...rest, active: 'gemini', providers }, keys: { gemini: '' } });
  ok('system password store works');
  host.stdin.end();
  await new Promise((r) => host.on('exit', r));

  const { chromium } = await import('playwright');
  const profile = await mkdtemp(join(tmpdir(), 'si-mail-'));
  if (!win) await cp(macManifest, join(profile, 'NativeMessagingHosts/com.si.mail.json'));
  const ext = join(base, 'extension');
  const browser = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  // The extension opens its page by itself when it is added.
  const until = Date.now() + 30_000;
  let page;
  while (!(page = browser.pages().find((p) => p.url().startsWith(`chrome-extension://${extensionId}/app.html`)))) {
    assert.ok(Date.now() < until, 'the app did not open by itself');
    await new Promise((r) => setTimeout(r, 200));
  }
  await page.getByRole('radio', { name: 'IMAP / SMTP' }).waitFor({ timeout: 30_000 });
  await browser.close();
  ok('the extension opens and talks to the engine');
  await writeFile(join(ext, 'stale.txt'), 'must disappear on reinstall');
}

try { await main(); process.exit(0); } catch (e) {
  // Annotations are readable on the public run page without signing in.
  console.log(`::error title=Installer check (${process.platform} ${process.arch})::${String(e?.stack ?? e).replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', '%0A')}`);
  process.exit(1);
}
