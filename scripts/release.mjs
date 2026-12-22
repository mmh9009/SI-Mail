// Builds a signed update from dist/ into dist/release: upload both files to the folder of `updateUrl`.
//   npm run release:key                       once: creates the signing key
//   npm run release -- --notes-ar "a|b" --notes-en "a|b" [--mandatory] [--min 0.2.0]
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const { values: o } = parseArgs({ options: {
  'new-key': { type: 'boolean' }, mandatory: { type: 'boolean', default: false }, min: { type: 'string' },
  'notes-ar': { type: 'string', default: '' }, 'notes-en': { type: 'string', default: '' }, page: { type: 'string' },
} });
const keyFile = process.env.SI_MAIL_RELEASE_KEY ?? join(homedir(), '.config/si-mail/release-key.pem');
const configFile = 'si-mail.config.json';
const publicText = (pem) => createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64');
const fail = (s) => { console.error(s); process.exit(1); };

if (o['new-key']) {
  if (existsSync(keyFile)) fail(`A key already exists: ${keyFile}\nReplacing it would stop installed copies from accepting updates.`);
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  await mkdir(dirname(keyFile), { recursive: true, mode: 0o700 });
  await writeFile(keyFile, pem, { mode: 0o600, flag: 'wx' });
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  config.updatePublicKey = publicText(pem);
  await writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`Signing key created: ${keyFile}\nBack it up and keep it private. The public half is now in ${configFile}.`);
  process.exit(0);
}

const config = JSON.parse(await readFile(configFile, 'utf8'));
if (!existsSync(keyFile)) fail('No signing key. Run "npm run release:key" first.');
const pem = await readFile(keyFile, 'utf8');
if (publicText(pem) !== config.updatePublicKey) fail(`The key in ${keyFile} does not match updatePublicKey in ${configFile}.`);

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const { version } = pkg;
if (JSON.parse(await readFile('dist/extension/manifest.json', 'utf8')).version !== version) fail('dist/ was built from another version. Run "npm run build".');

const files = { 'engine/engine.mjs': (await readFile('dist/engine/engine.mjs')).toString('base64') };
for (const e of await readdir('dist/extension', { recursive: true, withFileTypes: true })) {
  if (!e.isFile() || e.name === '.DS_Store') continue;
  const path = join(e.parentPath, e.name);
  files[`extension/${relative('dist/extension', path).split(sep).join('/')}`] = (await readFile(path)).toString('base64');
}
const data = gzipSync(JSON.stringify({ version, native: pkg.dependencies['@napi-rs/keyring'], files }), { level: 9 });
const sha256 = createHash('sha256').update(data).digest('hex');
// Must match signedText() in engine/src/update.ts.
const signature = sign(null, Buffer.from(`si-mail update\n${version}\n${sha256}`), createPrivateKey(pem)).toString('base64');
const list = (s) => s.split('|').map((x) => x.trim()).filter(Boolean);
const name = `si-mail-${version}.json.gz`;
const manifest = {
  version, mandatory: o.mandatory, ...(o.min ? { minVersion: o.min } : {}), released: new Date().toISOString().slice(0, 10),
  notes: { ar: list(o['notes-ar']), en: list(o['notes-en']) }, ...(o.page ? { page: o.page } : {}),
  package: { url: name, sha256, signature },
};
await rm('dist/release', { recursive: true, force: true });
await mkdir('dist/release', { recursive: true });
await writeFile(join('dist/release', name), data);
await writeFile('dist/release/update.json', `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`dist/release/update.json\ndist/release/${name} (${(data.length / 1e6).toFixed(1)} MB)`);
console.log(config.updateUrl ? `Upload both so that update.json is served at ${config.updateUrl}` : `Set updateUrl in ${configFile} to the address where update.json will live, then build and install again.`);
