/** Automatic replies and spam forwarding, end to end against mock mail, decision and writing servers. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { simpleParser } from 'mailparser';
import { addressedAs, colorsOf, defaultColors, myAddresses } from '../../shared/colors.ts';
import type { Automation, DecideSettings, MailRecord, MessageFull, MessageSummary, ReplyRule } from '../../shared/types.ts';
import { automaticKind, replyBlocked, unfinished } from '../src/auto.ts';
import type { AppConfig } from '../src/config.ts';
import { Engine } from '../src/engine.ts';
import { memoryVault, Store } from '../src/store.ts';
import { startDecide } from './helpers/cloud.ts';
import { startFakeAi } from './helpers/fake-ai.ts';
import { imapAccount, mime, PASS, startImap, startSmtp, USER } from './helpers/servers.ts';

const SEC = 'security@example.test';
let dir: string, config: AppConfig, accountId: string;
let imap: Awaited<ReturnType<typeof startImap>>, smtp: Awaited<ReturnType<typeof startSmtp>>, ai: Awaited<ReturnType<typeof startFakeAi>>, decide: Awaited<ReturnType<typeof startDecide>>;
const vault = memoryVault(), engines: Engine[] = [];
const make = () => { const e = new Engine(new Store(dir), vault, () => {}, { config }); engines.push(e); return e; };

const rules: ReplyRule[] = [
  { id: 'new', on: true, when: 'asks for a new service', reply: 'اشكره وقوله فريق المبيعات هيتواصل', rewrite: true, send: true },
  { id: 'change', on: true, when: 'asks for a change in the system', reply: 'Your change request was received.', rewrite: false, send: true },
  { id: 'draft', on: true, when: 'complains', reply: 'Sorry.', rewrite: false, send: false },
];
const automation: Automation = { forwardSpam: true, forwardTo: SEC, reply: true, rules };
const settings = (a: Automation): DecideSettings => ({ active: 'jev', auto: true, models: { jev: 'jev-latest', openai: 'gpt-6-luna' }, labels: [], automation: a });

let n = 0;
/** The body says how the stand-in model judges it. */
const arrive = (subject: string, body: string, { from = `Client ${n} <client${n}@x.test>`, to = USER, headers = '', ago = -60_000 } = {}) => {
  const raw = mime({ from, subject, to, date: new Date(Date.now() - ago).toUTCString(), id: `<auto-${++n}@x.test>` }, body);
  imap.imap.appendMessage('INBOX', [], false, headers ? raw.replace('MIME-Version', `${headers}\r\nMIME-Version`) : raw);
};
const sent = () => Promise.all(smtp.received.map(async (r) => ({ to: r.to, mail: await simpleParser(r.raw) })));
const records = async (e: Engine) => new Map((await e.handle('records.list', { accountId })).records.map((r) => [r.subject, r]));
async function until(e: Engine, ok: (r: Map<string, MailRecord>) => boolean): Promise<Map<string, MailRecord>> {
  for (const end = Date.now() + 10_000; ;) {
    const r = await records(e);
    if (ok(r)) return r;
    if (Date.now() > end) assert.fail(`timed out: ${JSON.stringify([...r.values()].map((x) => [x.subject, x.decision?.rule, x.auto]))}`);
    await new Promise((f) => setTimeout(f, 60));
  }
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'simail-auto-'));
  [imap, smtp, ai, decide] = await Promise.all([
    startImap(), startSmtp(),
    startFakeAi((p) => (p.includes('OPEN') ? 'We will call on [date].' : 'أهلًا، وصل طلبك.')),
    startDecide((name, email) => {
      if (name === 'spam') return email.includes('SPAM') ? 0.95 : 0.05;
      if (name === 'why') return email.includes('SPAM') ? 'credentials' : 'personal';
      if (name === 'phishing') return email.includes('PHISH') ? 0.5 : 0;
      if (name === 'rule') return email.includes('NEW') ? 'rule_0' : email.includes('CHANGE') ? 'rule_1' : email.includes('COMPLAINT') ? 'rule_2' : 'none';
      return name === 'priority' ? 'info' : name === 'topic' ? 'sales' : name === 'next' ? 'read' : 0;
    }),
  ]);
  config = { updateUrl: '', updatePublicKey: '', decideUrl: decide.url, oauth: { google: { clientId: '' }, microsoft: { clientId: '' } } };
  const e = make();
  accountId = (await e.handle('accounts.save', { account: { ...imapAccount(imap.port, smtp.port), id: '', signature: 'Mona, Example Co' }, password: PASS })).id;
  const c = { baseUrl: ai.url, fastModel: 'm', smartModel: 'm' };
  await e.handle('ai.save', { settings: { active: 'openai', providers: { anthropic: c, openai: c, gemini: c, deepseek: c } }, keys: { openai: 'good-key' } });
});
after(async () => { await Promise.all(engines.map((e) => e.stop())); imap.imap.close(); smtp.smtp.close(); ai.server.close(); decide.server.close(); await rm(dir, { recursive: true }); });

test('nothing happens by itself until it is switched on, and then only to new mail', async () => {
  const e = engines[0]!;
  arrive('before', 'NEW service please', { ago: 60_000 });
  await assert.rejects(e.handle('decide.save', { settings: settings({ ...automation, forwardTo: 'nobody' }), keys: {} }), { code: 'invalid' });
  await assert.rejects(e.handle('decide.save', { settings: settings({ ...automation, forwardTo: USER.toUpperCase() }), keys: {} }), { code: 'invalid' }, 'forwarding to oneself would loop');
  const view = await e.handle('decide.save', { settings: settings(automation), keys: { jev: 'good-key' } });
  assert.ok(view.automation.since);
  assert.equal((await e.handle('decide.save', { settings: settings(automation), keys: {} })).automation.since, view.automation.since, 'saving again changes nothing');
  await e.handle('records.list', { accountId });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(smtp.received.length, 0);
  assert.equal(decide.seen.length, 0);
});

test('new mail is answered by the matching rule, spam is forwarded, everything else is left alone', async () => {
  const e = engines[0]!;
  arrive('order', 'NEW service please', { from: 'Omar <omar@x.test>' });
  arrive('edit', 'CHANGE the report', { from: 'Huda <huda@x.test>' });
  arrive('angry', 'COMPLAINT', { from: 'Ali <ali@x.test>' });
  arrive('hello', 'just a greeting');
  arrive('win', 'SPAM NEW <b>http://evil.test</b>', { from: 'Bank <x@evil.test>' });
  arrive('fishy', 'PHISH NEW service');
  arrive('copied', 'NEW service', { to: 'boss@example.test' });
  arrive('robot', 'NEW service', { headers: 'Auto-Submitted: auto-replied' });
  arrive('newsletter', 'NEW service', { headers: 'List-Unsubscribe: <mailto:x@y.test>' });
  arrive('noreply', 'NEW service', { from: 'crm-noreply@x.test' });
  arrive('vague', 'NEW service OPEN', { from: 'Lina <lina@x.test>' });
  const r = await until(e, (m) => ['order', 'edit', 'angry', 'win', 'copied', 'robot', 'newsletter', 'noreply', 'vague'].every((s) => m.get(s)?.auto) && !!m.get('hello')?.decision && !!m.get('fishy')?.decision);
  const did = (s: string) => [r.get(s)!.auto?.did, r.get(s)!.auto?.why].filter(Boolean).join(':');
  assert.deepEqual(['order', 'edit', 'angry', 'win', 'copied', 'robot', 'newsletter', 'noreply', 'vague', 'hello', 'fishy'].map(did),
    ['replied', 'replied', 'drafted', 'forwarded', 'skipped:notTo', 'skipped:automatic', 'skipped:automatic', 'skipped:automatic', 'drafted', '', '']);
  assert.deepEqual([r.get('win')!.decision!.spam, r.get('win')!.decision!.why, r.get('order')!.decision!.why], [true, 'credentials', 'personal']);
  assert.ok(!r.get('before')?.auto);

  const out = await sent();
  assert.deepEqual(out.map((x) => x.to.join()).sort(), ['huda@x.test', 'omar@x.test', SEC].sort());
  const order = out.find((x) => x.to[0] === 'omar@x.test')!.mail, edit = out.find((x) => x.to[0] === 'huda@x.test')!.mail, spam = out.find((x) => x.to[0] === SEC)!.mail;
  assert.equal(order.subject, 'Re: order');
  assert.match(order.text!, /وصل طلبك[\s\S]*Mona, Example Co/);
  assert.ok(!order.text!.includes('NEW service'), 'the original is not quoted');
  assert.equal(order.headers.get('auto-submitted'), 'auto-replied');
  assert.match(order.inReplyTo!, /auto-/);
  assert.match(edit.text!, /^Your change request was received\./);
  assert.equal(spam.headers.get('auto-submitted'), 'auto-generated');
  assert.match(spam.text!, /password[\s\S]*From: Bank <x@evil\.test>[\s\S]*SPAM NEW/);
  assert.ok(!/<b>http|<a /.test(spam.html as string), 'nothing from the spam is live');
  assert.ok(ai.seen.every((s) => !JSON.stringify(s.body).includes('SPAM')), 'spam never reaches the writing model');

  const drafts = await e.handle('mail.list', { accountId, query: { folderId: 'Drafts', limit: 10 } });
  assert.deepEqual(drafts.items.map((m) => m.subject).sort(), ['Re: angry', 'Re: vague']);
  const inbox = await e.handle('mail.list', { accountId, query: { folderId: 'INBOX', limit: 50 } });
  assert.equal(inbox.items.find((m) => m.subject === 'order')!.answered, true);
});

test('the same sender is answered once a day, and two engines never answer twice', async () => {
  const a = engines[0]!, b = make();
  await b.handle('mail.folders', { accountId });
  const before = smtp.received.length;
  arrive('again', 'NEW service, second time', { from: 'omar@x.test' });
  arrive('race', 'CHANGE it', { from: 'race@x.test' });
  await Promise.all([a, b].map((e) => until(e, (m) => ['again', 'race'].every((s) => m.get(s)?.auto))));
  await new Promise((r) => setTimeout(r, 600));
  assert.equal((await records(a)).get('again')!.auto!.why, 'recent');
  assert.deepEqual(smtp.received.slice(before).map((x) => x.to[0]), ['race@x.test']);
});

test('switching off stops it', async () => {
  const e = engines[0]!, before = smtp.received.length, asked = decide.seen.length;
  await e.handle('decide.save', { settings: { ...settings(automation), active: 'off' }, keys: {} });
  arrive('late', 'NEW service');
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual([smtp.received.length, decide.seen.length], [before, asked]);
});

test('guards: automatic senders, own accounts, daily limit, open details', () => {
  assert.equal(automaticKind([['Subject', 'x'], ['Auto-Submitted', 'no']]), undefined);
  assert.equal(automaticKind([['Precedence', ' bulk']]), 'other');
  assert.equal(automaticKind([['X-SI-Mail-Auto', 'reply']]), 'si-mail');
  const m = { from: { name: '', address: 'a@x.test' }, to: [{ name: '', address: USER }], cc: [], replyTo: [], answered: false } as unknown as MessageFull;
  const now = Date.now();
  const past = (rule: string, hours: number) => ({ auto: { at: new Date(now - hours * 3_600_000).toISOString(), did: 'replied', to: 'A@x.test', rule } }) as MailRecord;
  const why = (x: Partial<MessageFull>, r: MailRecord[] = []) => replyBlocked({ ...m, ...x }, rules[0]!, [USER], [USER, 'other@example.test'], r, now);
  assert.equal(why({}), undefined);
  assert.equal(why({ replyTo: [{ name: '', address: 'other@example.test' }] }), 'own');
  assert.equal(why({ answered: true }), 'answered');
  assert.equal(why({}, [past('new', 25)]), undefined);
  assert.equal(why({}, [past('new', 1)]), 'recent');
  assert.equal(why({}, [past('b', 1)]), undefined);
  assert.equal(why({}, [past('b', 1), past('c', 2), past('d', 3)]), 'recent');
  assert.equal(unfinished('Call on [date]', ''), true);
  assert.equal(unfinished('Use [Portal]', 'use [Portal]'), false);
});

test('colours: To, CC, groups and extra rules', () => {
  const mine = myAddresses({ email: 'Me@Corp.test', aliases: ['m@corp.test'] });
  const p = (address: string) => ({ name: '', address });
  assert.equal(addressedAs({ to: [p('ME@corp.test')] }, mine), 'only');
  assert.equal(addressedAs({ to: [p('m@corp.test'), p('b@x')] }, mine), 'to');
  assert.equal(addressedAs({ to: [p('b@x')], cc: [p('me@corp.test')] }, mine), 'cc');
  assert.equal(addressedAs({ to: [p('team@corp.test')] }, mine), 'none');
  assert.equal(addressedAs({ to: [p('')] }, mine), undefined);
  const now = Date.parse('2026-12-20T00:00:00Z');
  const m: MessageSummary = { id: '1', folderId: 'f', subject: 'فاتورة ديسمبر', from: { name: 'أحمد', address: 'a@bupa.test' }, to: [p('me@corp.test')], date: '2026-12-10T00:00:00Z', preview: '', seen: true, flagged: false, answered: false, hasAttachments: true };
  const all = defaultColors().map((c) => ({ ...c, on: true }));
  const kinds = (x = m, r?: Partial<MailRecord>) => colorsOf(all, x, mine, r as MailRecord, now).map((c) => c.kind);
  assert.deepEqual(kinds(), ['only', 'to', 'external', 'files']);
  assert.deepEqual(kinds(m, { decision: { needsReply: true, deadline: true, phishing: true, sensitive: false, labels: [], priority: 'urgent' } }), ['fraud', 'only', 'to', 'urgent', 'late', 'deadline', 'external', 'files']);
  const own = (kind: 'from' | 'subject', value: string) => colorsOf([{ id: 'x', kind, value, on: true, color: '#000000' }], m, mine).length;
  assert.deepEqual([own('from', '@bupa.test, x'), own('from', 'احمد'), own('subject', 'فاتوره'), own('subject', ' , '), own('from', 'zzz')], [1, 1, 1, 0, 0]);
});
