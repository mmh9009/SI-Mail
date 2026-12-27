import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { AppConfig } from '../src/config.ts';
import { Engine } from '../src/engine.ts';
import { toMailError } from '../src/errors.ts';
import { memoryVault, splitting, Store } from '../src/store.ts';
import { newer, Updater } from '../src/update.ts';
import { makeRelease, newKey, startDecide, startOAuth, startUpdates } from './helpers/cloud.ts';
import { startImap, startSmtp, USER } from './helpers/servers.ts';

const TOKEN = 'access-token';
let dir: string, engine: Engine, config: AppConfig;
let imap: Awaited<ReturnType<typeof startImap>>, smtp: Awaited<ReturnType<typeof startSmtp>>;
let oauth: Awaited<ReturnType<typeof startOAuth>>, decide: Awaited<ReturnType<typeof startDecide>>, updates: Awaited<ReturnType<typeof startUpdates>>;
const vault = memoryVault();

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'simail-cloud-'));
  [imap, smtp, oauth, decide, updates] = await Promise.all([
    startImap([], ['UIDPLUS', 'MOVE', 'XOAUTH2', 'SASL-IR'], TOKEN), startSmtp(TOKEN), startOAuth(USER, TOKEN),
    startDecide((name, email) => ({ priority: 'urgent', topic: 'not-a-topic', next: 'REFUSE', reply: 0.9, deadline: 0.3, phishing: 0.45, sensitive: 0.1, label_0: 0.8, label_1: 0.2 }[name] ?? (email ? 0 : 0))),
    startUpdates(),
  ]);
  const endpoints = {
    authUrl: `${oauth.url}/auth`, tokenUrl: `${oauth.url}/token`,
    imap: { host: '127.0.0.1', port: imap.port, security: 'none' as const }, smtp: { host: '127.0.0.1', port: smtp.port, security: 'none' as const },
  };
  config = { updateUrl: '', updatePublicKey: '', decideUrl: decide.url, oauth: { google: { clientId: 'g', clientSecret: 's', endpoints }, microsoft: { clientId: '' } } };
  engine = new Engine(new Store(dir), vault, () => {}, { config });
});
after(async () => {
  await engine.stop();
  imap.imap.close(); smtp.smtp.close();
  for (const s of [oauth, decide, updates]) s.server.close();
  await rm(dir, { recursive: true });
});

test('sign-in: browser round trip, reading and sending with the token, renewal and withdrawal', async () => {
  const { flowId, url } = await engine.handle('oauth.begin', { provider: 'google' });
  const u = new URL(url);
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  const back = u.searchParams.get('redirect_uri')!;
  assert.match(back, /^http:\/\/127\.0\.0\.1:\d+$/);
  // A page guessing the port cannot finish or abort the sign-in without the state value.
  assert.equal((await fetch(`${back}/?code=evil&state=guess`)).status, 404);
  const finish = engine.handle('oauth.finish', { flowId, name: 'Mona' });
  assert.match(await (await fetch(url)).text(), /تم تسجيل الدخول/);
  const { account, warning } = await finish;
  assert.equal(warning, undefined);
  assert.equal(account.email, USER);
  assert.doesNotMatch(await readFile(join(dir, 'config.json'), 'utf8'), /refresh-1|access-token/);
  assert.equal((await engine.handle('mail.list', { accountId: account.id, query: { folderId: 'INBOX', limit: 10 } })).items.length, 2);
  await engine.handle('mail.send', { accountId: account.id, message: { to: [{ name: '', address: 'a@b.test' }], cc: [], bcc: [], subject: 's', html: 'h', text: 't', attachments: [] } });
  assert.equal(smtp.received.length, 1);
  assert.equal(await vault.get(`account:${account.id}`), 'refresh-1x', 'a rotated token replaces the old one');

  // Editing may not redirect the token to another server.
  const edited = await engine.handle('accounts.save', { account: { ...account, name: 'New', imap: { host: 'evil.test', port: 993, security: 'tls' } } });
  assert.equal(edited.imap!.host, '127.0.0.1');
  assert.equal(edited.name, 'New');
  await assert.rejects(engine.handle('accounts.save', { account: { ...account, id: 'other' } }), { code: 'invalid' });

  const again = await engine.handle('oauth.begin', { provider: 'google' });
  const second = engine.handle('oauth.finish', { flowId: again.flowId, name: '' });
  await fetch(again.url);
  assert.equal((await second).account.id, account.id, 'the same mailbox is renewed, not added twice');
  assert.equal((await engine.handle('accounts.list', undefined)).length, 1);

  oauth.state.revoked = true;
  await engine.handle('accounts.save', { account: edited });
  await assert.rejects(engine.handle('mail.folders', { accountId: account.id }), { code: 'signin' });
});

test('sign-in: cancelling and missing setup are reported', async () => {
  const { flowId } = await engine.handle('oauth.begin', { provider: 'google' });
  const finish = engine.handle('oauth.finish', { flowId, name: '' });
  await engine.handle('oauth.cancel', { flowId });
  await assert.rejects(finish, { code: 'cancelled' });
  await assert.rejects(engine.handle('oauth.begin', { provider: 'microsoft' }), { code: 'invalid' });
});

for (const id of ['jev', 'openai'] as const) {
  test(`decide: ${id} maps answers, drops unknown and refused ones`, async () => {
    const labels = [{ name: 'Bupa', when: 'from Bupa' }, { name: 'Other', when: '' }, { name: ' ', when: 'x' }];
    const settings = { active: id, auto: true, models: { jev: 'jev-latest', openai: 'gpt-6-luna' }, labels, automation: { forwardSpam: false, forwardTo: '', reply: false, rules: [] } };
    const view = await engine.handle('decide.save', { settings, keys: { [id]: 'good-key' } });
    assert.equal(view.hasKey[id], true);
    assert.equal(view.labels.length, 2);
    assert.ok(!JSON.stringify(view).includes('good-key'));
    const d = await engine.handle('decide.email', { email: 'Subject: hi' });
    assert.deepEqual(d, { priority: 'urgent', topic: undefined, next: undefined, needsReply: true, deadline: false, phishing: true, sensitive: false, spam: false, why: undefined, labels: ['Bupa'], asked: ['Bupa', 'Other'] });
    if (id === 'jev') assert.deepEqual(Object.keys(decide.seen.at(-1)!.body).sort(), ['model', 'questions', 'state']);
    // Without a writing key the inbox can still be sorted.
    assert.deepEqual(await engine.handle('ai.triage', { lang: 'ar', items: [{ id: 'm1', from: 'a', subject: 'b', preview: 'c' }] }), [{ id: 'm1', priority: 'urgent', reason: '' }]);
    await engine.handle('decide.save', { settings, keys: { [id]: 'bad' } });
    await assert.rejects(engine.handle('decide.email', { email: 'x' }), { code: 'ai_key' });
    await engine.handle('decide.save', { settings, keys: { [id]: '' } });
    await assert.rejects(engine.handle('decide.email', { email: 'x' }), { code: 'ai_key' });
  });
}

test('updates: notice, mandatory, minimum version, and never a dead end', async () => {
  const { key, publicKey } = newKey();
  const u = new Updater({ ...config, updateUrl: `${updates.url}/update.json`, updatePublicKey: publicKey }, dir, '1.2.0');
  const pack = makeRelease('1.10.0', { a: '' }, key).package;
  const status = async (m: object) => { updates.site.manifest = m; const s = await u.check(); return [s.available, s.mandatory, s.canInstall]; };
  assert.deepEqual(await status({ version: '1.2.0', mandatory: true, package: pack }), [false, false, false]);
  assert.deepEqual(await status({ version: '1.10.0', package: pack }), [true, false, true]);
  assert.deepEqual(await status({ version: '1.10.0', mandatory: true, package: pack }), [true, true, true]);
  assert.deepEqual(await status({ version: '1.10.0', minVersion: '1.3.0', package: pack }), [true, true, true]);
  assert.deepEqual(await status({ version: '1.10.0', minVersion: '1.2.0', package: pack }), [true, false, true]);
  assert.deepEqual(await status({ version: '1.10.0', mandatory: true }), [true, false, false]);
  await assert.rejects(status({ version: 'latest' }), { code: 'invalid' });
  assert.equal(newer('0.10.0', '0.9.9'), true);
  await assert.rejects(new Updater({ ...config, updateUrl: 'http://example.test/u.json' }).check(), { code: 'invalid' });
});

test('updates: only a signed, complete, newer package replaces the installation', async () => {
  const base = join(dir, 'app');
  await mkdir(join(base, 'extension'), { recursive: true });
  await mkdir(join(base, 'engine'), { recursive: true });
  await writeFile(join(base, 'extension/manifest.json'), 'old');
  await writeFile(join(base, 'extension/gone.js'), 'old');
  await writeFile(join(base, 'engine/engine.mjs'), 'old');
  await writeFile(join(base, 'engine/launch.sh'), 'keep');
  const { key, publicKey } = newKey();
  const u = new Updater({ ...config, updateUrl: `${updates.url}/update.json`, updatePublicKey: publicKey }, base, '1.0.0');
  const files = { 'engine/engine.mjs': 'new', 'extension/manifest.json': 'new', 'extension/assets/a.js': 'a' };
  const publish = (version: string, r: ReturnType<typeof makeRelease>, claimed = version) => { updates.site.manifest = { version: claimed, package: r.package }; updates.site.data = r.data; };
  const refused = async (why: string) => {
    await assert.rejects(u.install(), { code: 'invalid' }, why);
    assert.equal(await readFile(join(base, 'engine/engine.mjs'), 'utf8'), 'old', why);
    assert.equal(await readFile(join(base, 'extension/manifest.json'), 'utf8'), 'old', why);
  };
  publish('2.0.0', makeRelease('2.0.0', files, newKey().key)); await refused('another key');
  publish('2.0.0', makeRelease('2.0.0', files, key)); updates.site.data = makeRelease('2.0.0', { ...files, 'extension/x.js': 'evil' }, key).data; await refused('swapped file');
  publish('1.5.0', makeRelease('1.5.0', files, key), '3.0.0'); await refused('old package relabelled as new');
  publish('0.9.0', makeRelease('0.9.0', files, key)); await refused('downgrade');
  publish('2.0.0', makeRelease('2.0.0', { ...files, 'extension/../../evil': 'x' }, key)); await refused('path escape');
  publish('2.0.0', makeRelease('2.0.0', { 'engine/engine.mjs': 'new' }, key)); await refused('incomplete');
  publish('2.0.0', makeRelease('2.0.0', files, key, '^99.0.0')); await refused('other native module');

  publish('2.0.0', makeRelease('2.0.0', files, key));
  assert.deepEqual(await u.install(), { version: '2.0.0' });
  assert.equal(await readFile(join(base, 'engine/engine.mjs'), 'utf8'), 'new');
  assert.equal(await readFile(join(base, 'engine/launch.sh'), 'utf8'), 'keep');
  assert.deepEqual((await readdir(join(base, 'extension'))).sort(), ['assets', 'manifest.json']);
  assert.deepEqual((await readdir(base)).sort(), ['engine', 'extension']);
});

test('long secrets survive a store with small entries', async () => {
  const raw = memoryVault();
  const v = splitting({ ...raw, set: async (k, s) => { assert.ok(s.length <= 1000); await raw.set(k, s); } });
  const long = 'x'.repeat(2500) + 'end';
  await v.set('k', long);
  assert.equal(await v.get('k'), long);
  await v.set('k', 'short');
  assert.equal(await v.get('k'), 'short');
  assert.equal(await raw.get('k#0'), null);
  await v.set('k', long); await v.delete('k');
  assert.equal(await v.get('k'), null);
  assert.equal(await raw.get('k#2'), null);
});

test('a refused server name is not reported as an untrusted certificate', () => {
  const e = Object.assign(new Error('write EPROTO 0A000458:SSL routines:ssl3_read_bytes:tlsv1 unrecognized name'), { code: 'EPROTO' });
  assert.equal(toMailError(e).code, 'handshake');
  assert.equal(toMailError(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })).code, 'tls');
});
