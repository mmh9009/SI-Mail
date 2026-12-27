import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import type { AccountConfig, OutgoingMessage } from '../../shared/types.ts';
import type { MailError } from '../src/errors.ts';
import { aqs, EwsProvider, normalizeEwsUrl, type EwsOptions } from '../src/providers/ews.ts';
import type { NewMail } from '../src/providers/provider.ts';
import { descendants, DOMAIN, EwsMock, kid, PASSWORD, USER, type MockItem, type MockOptions } from './ews-mock.ts';

const b64 = (s: string) => Buffer.from(s).toString('base64');
const sara = { name: 'Sara Ali', address: 'sara@example.com' };
const me = { name: 'Me', address: 'me@example.com' };

const seed = (): MockItem[] => [
  { id: 'm1', folder: 'inbox', subject: 'Old report', received: '2026-01-01T08:00:00Z', read: true, from: sara, to: [me], text: 'old  body\r\n text' },
  { id: 'm2/+=', folder: 'inbox', subject: 'تقرير <b> & "x"', received: '2026-01-02T08:00:00Z', flagged: true, verb: 104, from: { name: 'Legacy', address: '/O=ORG/CN=LEGACY' }, smtp: 'legacy@example.com', to: [me], text: 'report two' },
  { id: 'mr', folder: 'inbox', element: 'MeetingRequest', subject: 'Meeting', received: '2026-01-03T08:00:00Z', from: sara, to: [me], html: '<p>Join</p>', text: 'Join', cc: [me], headers: { Precedence: 'bulk' } },
  {
    id: 'm4', folder: 'inbox', subject: 'With files', received: '2026-01-04T08:00:00Z', from: sara, to: [me, sara], text: '0012',
    html: '<p>1 &lt; 2 &amp;amp;</p><img src="cid:img1@x">', messageId: '<4@x>', references: '<1@x>\r\n <2@x>',
    attachments: [
      { id: 'a1', name: 'logo.png', mime: 'image/png', base64: b64('png'), contentId: '<img1@x>', isInline: true },
      { id: 'a2', name: 'data.bin', base64: b64('data'), contentId: 'unused', isInline: true },
      { id: 'a3', name: 'Fwd: hello', base64: b64('Subject: inner\r\n\r\nhi'), item: true },
    ],
  },
];

async function setup(t: TestContext, options: MockOptions = {}, account: Partial<Omit<AccountConfig, 'ews'>> & { ews?: Partial<NonNullable<AccountConfig['ews']>> } = {}, password = PASSWORD, ews: EwsOptions = {}) {
  const mock = await new EwsMock(options).start();
  mock.items = seed();
  const provider = new EwsProvider({
    id: 'a', type: 'ews', name: 'Me', email: 'me@example.com', username: USER, ...account,
    ews: { url: mock.url, auth: options.auth === 'basic' ? 'basic' : 'ntlm', domain: DOMAIN, ...account.ews },
  }, password, ews);
  t.after(async () => { await provider.close(); await mock.stop(); });
  return { mock, provider };
}
const code = (expected: string) => (e: MailError) => e.code === expected && !e.message.includes(PASSWORD);
const clean = (mock: EwsMock) => { assert.deepEqual(mock.schemaErrors, []); assert.deepEqual(mock.authFailures, []); };

test('url normalisation and Basic over http', () => {
  assert.equal(normalizeEwsUrl('mail.example.com').href, 'https://mail.example.com/EWS/Exchange.asmx');
  assert.equal(normalizeEwsUrl('mail.example.com:8443/ews/').href, 'https://mail.example.com:8443/EWS/Exchange.asmx');
  assert.equal(normalizeEwsUrl(' https://u:p@h/custom.asmx ').href, 'https://h/custom.asmx');
  assert.throws(() => normalizeEwsUrl('ftp://h'), code('invalid'));
  assert.throws(() => normalizeEwsUrl(''), code('invalid'));
  const account: AccountConfig = { id: 'a', type: 'ews', name: '', email: '', username: 'u', ews: { url: 'http://mail.example.com', auth: 'basic' } };
  assert.throws(() => new EwsProvider(account, 'p'), code('invalid'));
});

test('AQS terms cannot be hijacked by user text', () => {
  assert.equal(aqs({ search: 'مرحبا world', unreadOnly: true, flaggedOnly: true }), 'مرحبا world isread:false isflagged:true');
  assert.equal(aqs({ search: 'from:x OR a"b (c) -d' }), '"from:x" "OR" a b "(c)" "-d"');
  assert.equal(aqs({ search: ' * ', unreadOnly: true }), '');
});

test('NTLM: one handshake per connection, reused and renewed', async (t) => {
  const { mock, provider } = await setup(t);
  await provider.listFolders();
  await provider.listFolders();
  assert.equal(mock.handshakes, 1);
  assert.equal(new Set(mock.requests.map((r) => r.socket)).size, 1);
  mock.forgetLogins();
  await provider.listFolders();
  assert.equal(mock.handshakes, 2);
  mock.dropConnections();
  await provider.listFolders();
  await Promise.all(Array.from({ length: 8 }, () => provider.getMessage('inbox', 'm1')));
  assert.ok(mock.handshakes <= 6);
  clean(mock);
});

test('NTLM over TLS with channel binding, and certificate checking', async (t) => {
  const { mock, provider } = await setup(t, { tls: true }, { allowInvalidCert: true, username: `${DOMAIN}\\${USER}`, ews: { domain: undefined } });
  assert.ok((await provider.listFolders()).length);
  clean(mock);
  const strict = new EwsProvider({ id: 'b', type: 'ews', name: '', email: '', username: USER, ews: { url: mock.url, auth: 'ntlm' } }, PASSWORD);
  await assert.rejects(strict.listFolders(), code('tls'));
  await strict.close();
});

test('NTLM tokens under Negotiate', async (t) => {
  const { mock, provider } = await setup(t, { auth: 'negotiate' });
  assert.ok((await provider.listFolders()).length);
  clean(mock);
});

test('Basic, wrong passwords and wrong method', async (t) => {
  const basic = await setup(t, { auth: 'basic' });
  assert.ok((await basic.provider.listFolders()).length);
  const wrong = await setup(t, {}, {}, 'bad');
  const results = await Promise.allSettled([wrong.provider.listFolders(), wrong.provider.listFolders(), wrong.provider.getMessage('inbox', 'm1')]);
  for (const r of results) assert.ok(r.status === 'rejected' && code('auth')(r.reason));
  assert.equal(wrong.mock.authFailures.length, 1, 'parallel calls must not multiply failed logins');
  const method = await setup(t, { auth: 'basic' }, { ews: { auth: 'ntlm' } });
  await assert.rejects(method.provider.listFolders(), (e: MailError) => e.code === 'auth' && /try Basic/.test(e.message));
});

test('network failures and wrong addresses', async (t) => {
  const { mock, provider } = await setup(t, {}, { ews: { url: 'http://127.0.0.1:1/' } });
  await assert.rejects(provider.listFolders(), code('network'));
  const other = new EwsProvider({ id: 'b', type: 'ews', name: '', email: '', username: USER, ews: { url: `${mock.url}owa`, auth: 'ntlm', domain: DOMAIN } }, PASSWORD);
  await assert.rejects(other.listFolders(), code('invalid'));
  await other.close();
});

test('server busy is retried once', async (t) => {
  const { mock, provider } = await setup(t);
  mock.busy = 1;
  assert.ok((await provider.listFolders()).length);
  mock.busy = 2;
  await assert.rejects(provider.listFolders(), code('network'));
});

test('folder tree', async (t) => {
  const { mock, provider } = await setup(t, { folderPage: 5 });
  const folders = await provider.listFolders();
  assert.deepEqual(folders.map((f) => [f.name, f.depth, f.role]), [
    ['Inbox', 0, 'inbox'], ['Projects', 1, undefined], ['Deep & <nested>', 2, undefined],
    ['Drafts', 0, 'drafts'], ['Sent Items', 0, 'sent'], ['Archive', 0, 'archive'], ['Deleted Items', 0, 'trash'],
    ['Alpha', 0, undefined], ['Under calendar', 0, undefined], ['Zeta', 0, undefined],
  ]);
  assert.deepEqual([folders[0].unread, folders[0].total], [3, 4]);
  assert.equal(mock.requests.filter((r) => r.action === 'FindFolder').length, 3);
  clean(mock);
});

test('message list: order, paging and mapping', async (t) => {
  const { mock, provider } = await setup(t);
  const first = await provider.listMessages({ folderId: 'inbox', limit: 3 });
  assert.deepEqual(first.items.map((m) => m.id), ['m4', 'mr', 'm2/+=']);
  assert.equal(first.nextCursor, '3');
  const second = await provider.listMessages({ folderId: 'inbox', limit: 3, cursor: first.nextCursor });
  assert.deepEqual(second.items, [{
    id: 'm1', folderId: 'inbox', subject: 'Old report', from: sara, to: [me], date: '2026-01-01T08:00:00.000Z',
    preview: 'old body text', seen: true, flagged: false, answered: false, hasAttachments: false,
  }]);
  assert.equal(second.nextCursor, undefined);
  const [files, meeting, legacy] = first.items;
  assert.equal(files.preview, '0012');
  assert.deepEqual([meeting.cc, files.cc], [[me], undefined]);
  assert.equal(meeting.seen, true);
  assert.equal(legacy.subject, 'تقرير <b> & "x"');
  assert.deepEqual(legacy.from, { name: 'Legacy', address: 'legacy@example.com' });
  assert.ok(legacy.flagged && legacy.answered && !legacy.seen);
  assert.deepEqual(await provider.getSummaries('inbox', ['gone', 'm1']), second.items);
  assert.deepEqual(await provider.getSummaries('sentitems', ['m1']), []);
  await assert.rejects(provider.listMessages({ folderId: 'nope', limit: 3 }), code('not_found'));
  clean(mock);
});

test('search and filters', async (t) => {
  const { mock, provider } = await setup(t);
  const ids = async (q: object) => (await provider.listMessages({ folderId: 'inbox', limit: 10, ...q })).items.map((m) => m.id);
  assert.deepEqual(await ids({ unreadOnly: true, flaggedOnly: true }), ['m2/+=']);
  assert.equal(descendants(mock.last('FindItem'), 't:IsEqualTo').length, 2);
  assert.deepEqual(await ids({ flaggedOnly: true }), ['m2/+=']);
  assert.deepEqual(await ids({ search: 'report' }), ['m2/+=', 'm1']);
  assert.deepEqual(await ids({ search: 'report', unreadOnly: true }), ['m2/+=']);
  const find = mock.last('FindItem');
  assert.equal(kid(find, 'm:QueryString')?.text, 'report isread:false');
  assert.equal(kid(find, 'm:Restriction'), undefined);
  assert.deepEqual(await ids({ search: '<&\u0001>x' }), []);
  clean(mock);
});

test('full message and attachments', async (t) => {
  const { mock, provider } = await setup(t);
  const m = await provider.getMessage('inbox', 'm4');
  assert.equal(m.html, '<p>1 &lt; 2 &amp;amp;</p><img src="cid:img1@x">');
  assert.equal(m.text, '0012');
  assert.equal(m.messageId, '<4@x>');
  assert.deepEqual([m.automatic, (await provider.getMessage('inbox', 'mr')).automatic], [undefined, 'other']);
  assert.deepEqual(m.references, ['<1@x>', '<2@x>']);
  assert.deepEqual(m.to, [me, sara]);
  assert.deepEqual(m.attachments.map((a) => [a.filename, a.mime, a.contentId, a.inline]), [
    ['logo.png', 'image/png', 'img1@x', true], ['data.bin', 'application/octet-stream', 'unused', false], ['Fwd: hello.eml', 'message/rfc822', undefined, false],
  ]);
  assert.equal(mock.items.find((i) => i.id === 'm4')!.read, undefined);
  assert.deepEqual(await provider.getAttachment('inbox', 'm4', 'a2'), { filename: 'data.bin', mime: 'application/octet-stream', base64: b64('data') });
  assert.deepEqual(await provider.getAttachment('inbox', 'm4', 'a3'), { filename: 'Fwd: hello.eml', mime: 'message/rfc822', base64: b64('Subject: inner\r\n\r\nhi') });
  assert.equal((await provider.getMessage('inbox', 'mr')).html, '<p>Join</p>');
  await assert.rejects(provider.getMessage('inbox', 'gone'), code('not_found'));
  await assert.rejects(provider.getAttachment('inbox', 'm4', 'gone'), code('not_found'));
  clean(mock);
});

test('large and heavily escaped bodies', async (t) => {
  const { mock, provider } = await setup(t);
  const html = '<td class="a">&nbsp;</td>'.repeat(40_000);
  const base64 = Buffer.alloc(8 * 1024 * 1024, 1).toString('base64');
  mock.items.push({ id: 'big', folder: 'inbox', subject: 'Big', received: '2026-01-05T00:00:00Z', html, attachments: [{ id: 'big1', name: 'big', base64 }] });
  assert.ok((await provider.getMessage('inbox', 'big')).html === html);
  assert.ok((await provider.getAttachment('inbox', 'big', 'big1')).base64 === base64);
});

test('flags', async (t) => {
  const { mock, provider } = await setup(t);
  await provider.setFlags('inbox', ['m1', 'm2/+='], { seen: false, flagged: true, answered: true });
  for (const id of ['m1', 'm2/+=']) {
    const i = mock.items.find((x) => x.id === id)!;
    assert.deepEqual([i.read, i.flagged, i.verb], [false, true, 102]);
  }
  const { attrs } = mock.last('UpdateItem');
  assert.deepEqual([attrs.ConflictResolution, attrs.MessageDisposition, attrs.SuppressReadReceipts], ['AlwaysOverwrite', 'SaveOnly', 'true']);
  const count = mock.requests.length;
  await provider.setFlags('inbox', ['m1'], {});
  await provider.setFlags('inbox', [], { seen: true });
  assert.equal(mock.requests.length, count);
  clean(mock);
});

test('move and delete, with items that vanished', async (t) => {
  const { mock, provider } = await setup(t);
  const where = (id: string) => mock.items.find((i) => i.id === id)?.folder;
  await provider.move('inbox', ['gone', 'm1'], 'alpha');
  assert.equal(where('m1'), 'alpha');
  await assert.rejects(provider.move('inbox', ['gone'], 'alpha'), code('not_found'));
  await provider.remove('alpha', ['m1']);
  assert.equal(where('m1'), 'trash');
  await provider.remove('trash', ['m1']);
  assert.equal(where('m1'), undefined);
  assert.equal(mock.last('DeleteItem').attrs.DeleteType, 'SoftDelete');
  const many = Array.from({ length: 150 }, (_, i): MockItem => ({ id: `x${i}`, folder: 'inbox', subject: '', received: '2025-01-01T00:00:00Z' }));
  mock.items.push(...many);
  await provider.remove('inbox', many.map((m) => m.id));
  assert.ok(many.every((m) => m.folder === 'trash'));
  clean(mock);
});

const outgoing: OutgoingMessage = {
  to: [sara], cc: [], bcc: [{ name: 'Boss & <Co>', address: 'boss@example.com' }], subject: 'Re: hello', html: '<p>hi</p>', text: 'hi', attachments: [],
  inReplyTo: '<1@x>', references: ['<0@x>', '<1@x>'],
};

test('send keeps Bcc and thread headers, on a new connection', async (t) => {
  const { mock, provider } = await setup(t);
  await provider.listFolders();
  assert.deepEqual(await provider.send(outgoing), {});
  const sent = mock.items.at(-1)!;
  assert.equal(sent.folder, 'sent');
  assert.deepEqual(sent.bcc, ['boss@example.com']);
  assert.match(sent.mime!, /^In-Reply-To: <1@x>\r$/m);
  assert.match(sent.mime!, /^References: <0@x> <1@x>\r$/m);
  assert.match(sent.mime!, /^To: .*sara@example\.com/m);
  assert.doesNotMatch(sent.mime!, /boss@example\.com/);
  assert.equal(mock.last('CreateItem').attrs.MessageDisposition, 'SendAndSaveCopy');
  assert.notEqual(mock.requests.at(-1)!.socket, mock.requests[0].socket);
  clean(mock);
});

test('drafts replace the previous version', async (t) => {
  const { mock, provider } = await setup(t);
  const first = await provider.saveDraft(outgoing);
  assert.deepEqual(first, { folderId: 'drafts', id: 'new1' });
  const second = await provider.saveDraft({ ...outgoing, subject: 'v2' }, first!);
  assert.deepEqual(mock.items.filter((i) => i.folder === 'drafts').map((i) => i.id), [second!.id]);
  const draft = await provider.getMessage('drafts', second!.id);
  assert.deepEqual(draft.bcc.map((a) => a.address), ['boss@example.com']);
  assert.deepEqual(draft.from, me);
  assert.ok(await provider.saveDraft(outgoing, { folderId: 'drafts', id: 'gone' }));
  clean(mock);
});

test('watch reports only new unread mail and survives errors', async (t) => {
  const { mock, provider } = await setup(t, {}, {}, PASSWORD, { pollMs: 15 });
  const seen: NewMail[] = [];
  let wake = () => {};
  const next = () => new Promise<void>((r) => { wake = r; });
  provider.watch((n) => { seen.push(n); wake(); throw new Error('listener bug'); });
  const polls = async (n: number) => {
    const target = mock.requests.length + n;
    while (mock.requests.length < target) await new Promise((r) => setTimeout(r, 5));
  };
  await polls(5);
  assert.equal(seen.length, 0);
  // Same second as the newest known message: must still be noticed.
  let arrived = next();
  mock.items.push({ id: 'n1', folder: 'inbox', subject: 'Fresh', received: '2026-01-04T08:00:00Z', from: sara });
  await arrived;
  assert.deepEqual([...seen], [{ folderId: 'inbox', count: 1, latest: { from: 'Sara Ali', subject: 'Fresh' } }]);
  mock.busy = 2;
  mock.items.push({ id: 'n2', folder: 'inbox', subject: 'Read elsewhere', received: '2026-01-05T08:00:00Z', read: true, from: sara });
  await polls(4);
  assert.equal(seen.length, 1);
  arrived = next();
  mock.items.push(
    { id: 'n3', folder: 'inbox', subject: 'A', received: '2026-01-06T08:00:00Z', from: sara },
    { id: 'n4', folder: 'inbox', subject: 'B', received: '2026-01-07T08:00:00Z', from: sara },
  );
  await arrived;
  assert.deepEqual([seen[1].count, seen[1].latest?.subject], [2, 'B']);
  await provider.close();
  await assert.rejects(provider.listFolders(), code('network'));
  clean(mock);
});
