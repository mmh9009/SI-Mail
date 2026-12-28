import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { OutgoingMessage } from '../../shared/types.ts';
import { ImapProvider } from '../src/providers/imap.ts';
import { ARABIC, imapAccount, mime, PASS, startImap, startSmtp } from './helpers/servers.ts';

let imap: Awaited<ReturnType<typeof startImap>>, smtp: Awaited<ReturnType<typeof startSmtp>>, p: ImapProvider;
before(async () => {
  [imap, smtp] = await Promise.all([startImap(), startSmtp()]);
  p = new ImapProvider(imapAccount(imap.port, smtp.port), PASS);
});
after(async () => { await p.close(); imap.imap.close(); smtp.smtp.close(); });

const out = (x: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  to: [{ name: 'Sarah', address: 'sarah@partner.test' }], cc: [], bcc: [{ name: '', address: 'boss@example.test' }],
  subject: 'رد: Prices', html: '<p dir="rtl">تمام</p>', text: 'تمام', attachments: [], inReplyTo: '<rich-1@partner.test>', references: ['<rich-1@partner.test>'], ...x,
});
const list = (folderId: string, q = {}) => p.listMessages({ folderId, limit: 50, ...q });

test('folders come back as an ordered tree with roles and counts', async () => {
  const f = await p.listFolders();
  assert.deepEqual(f.slice(0, 5).map((x) => x.role), ['inbox', 'drafts', 'sent', 'junk', 'trash']);
  assert.equal(f[0]!.unread, 1);
  assert.equal(f[0]!.total, 2);
  assert.deepEqual(f.filter((x) => x.depth === 1).map((x) => x.name), ['Home Care']);
});

test('list: newest first, decoded previews, paging, filters and search', async () => {
  const a = await list('INBOX');
  assert.equal(a.items[0]!.subject, 'تقرير المطالبات المرفوضة لشهر نوفمبر');
  assert.equal(a.items[0]!.from.name, 'خالد العتيبي');
  assert.match(a.items[0]!.preview, /السلام عليكم، نأمل تزويدنا/);
  assert.match(a.items[1]!.preview, /home visits/);
  assert.equal(a.items[1]!.hasAttachments, true);
  assert.equal(a.items[0]!.hasAttachments, false);
  const p1 = await list('INBOX', { limit: 1 });
  assert.equal(p1.items.length, 1);
  const p2 = await list('INBOX', { limit: 1, cursor: p1.nextCursor });
  assert.equal(p2.items[0]!.id, a.items[1]!.id);
  assert.equal(p2.nextCursor, undefined);
  assert.deepEqual((await list('INBOX', { unreadOnly: true })).items.map((m) => m.id), [a.items[1]!.id]);
  assert.deepEqual((await list('INBOX', { search: 'sarah' })).items.map((m) => m.id), [a.items[1]!.id]);
  assert.deepEqual((await list('INBOX', { search: 'zzz-none' })).items, []);
});

test('get: html, inline and regular attachments, without marking as read', async () => {
  const id = (await list('INBOX')).items[1]!.id;
  const m = await p.getMessage('INBOX', id);
  assert.match(m.html!, /cid:logo@x/);
  assert.equal(m.seen, false);
  assert.equal((await list('INBOX')).items[1]!.seen, false);
  assert.deepEqual(m.attachments.map((a) => [a.filename, a.inline]), [['logo.png', true], ['prices.pdf', false], ['photo.png', false], ['details.html', false]]);
  const a = await p.getAttachment('INBOX', id, m.attachments[1]!.id);
  assert.match(Buffer.from(a.base64, 'base64').toString(), /^%PDF-1\.4[\s\S]*%%EOF\n$/);
  await assert.rejects(p.getMessage('INBOX', '9999'), { code: 'not_found' });
});

test('flags, move, delete to trash, then permanent delete', async () => {
  const id = (await list('INBOX')).items[1]!.id;
  await p.setFlags('INBOX', [id], { seen: true, flagged: true });
  let m = (await list('INBOX')).items[1]!;
  assert.deepEqual([m.seen, m.flagged], [true, true]);
  await p.setFlags('INBOX', [id], { seen: false, flagged: false });
  m = (await list('INBOX')).items[1]!;
  assert.deepEqual([m.seen, m.flagged], [false, false]);

  imap.imap.appendMessage('INBOX', [], false, mime({ from: 'x@y.test', subject: 'temp', date: 'Tue, 22 Dec 2026 08:00:00 +0300' }, 'bye'));
  const temp = (await list('INBOX')).items[0]!; // the mock server does not search inside encoded subjects
  await p.move('INBOX', [temp.id], 'Projects/Home Care');
  const moved = (await list('Projects/Home Care')).items[0]!;
  await p.remove('Projects/Home Care', [moved.id]);
  const trashed = (await list('Trash')).items[0]!;
  assert.equal(trashed.subject, 'temp');
  await p.remove('Trash', [trashed.id]);
  assert.equal((await list('Trash')).items.length, 0);
  assert.equal((await list('INBOX')).items.length, 2);
});

test('send: delivers to bcc without leaking it, threads, and files one copy in Sent', async () => {
  const res = await p.send(out({ attachments: [{ filename: 'ملف.txt', mime: 'text/plain', base64: Buffer.from('hi').toString('base64') }] }));
  assert.equal(res.warning, undefined);
  const got = smtp.received.at(-1)!;
  assert.deepEqual(got.to, ['sarah@partner.test', 'boss@example.test']);
  assert.doesNotMatch(got.raw, /boss@example/);
  assert.match(got.raw, /In-Reply-To: <rich-1@partner\.test>/);
  const sent = (await list('Sent')).items;
  assert.equal(sent.length, 1);
  const copy = await p.getMessage('Sent', sent[0]!.id);
  assert.equal(copy.bcc[0]!.address, 'boss@example.test');
  assert.equal(copy.attachments[0]!.filename, 'ملف.txt');
  assert.equal(copy.messageId, got.raw.match(/^Message-ID: (.+)$/im)![1]!.trim());
});

test('drafts are replaced, not duplicated', async () => {
  const d1 = await p.saveDraft(out({ subject: 'v1' }));
  assert.ok(d1);
  await p.saveDraft(out({ subject: 'v2' }), d1);
  assert.deepEqual((await list('Drafts')).items.map((m) => m.subject), ['v2']);
});

test('watch reports new mail with sender and subject', async () => {
  const got = new Promise<{ count: number; latest?: { subject: string } }>((r) => p.watch(r));
  await new Promise((r) => setTimeout(r, 600));
  imap.imap.appendMessage('INBOX', [], false, ARABIC);
  const n = await got;
  assert.equal(n.count, 1);
  assert.equal(n.latest!.subject, 'تقرير المطالبات المرفوضة لشهر نوفمبر');
});

test('wrong password and unreachable server give typed errors', async () => {
  const bad = new ImapProvider(imapAccount(imap.port, smtp.port), 'nope');
  await assert.rejects(bad.listFolders(), { code: 'auth' });
  await assert.rejects(bad.verifySmtp(), { code: 'auth' });
  await bad.close();
  const off = new ImapProvider(imapAccount(1, 1), PASS);
  await assert.rejects(off.listFolders(), { code: 'network' });
  await off.close();
});

test('a server without UIDPLUS or MOVE: other clients\' \\Deleted messages survive, drafts are still replaced', async () => {
  const old = await startImap([{ raw: mime({ from: 'x@y.test', subject: 'pending', date: 'Tue, 22 Dec 2026 08:00:00 +0300' }, 'keep'), flags: ['\\Deleted'] }], []);
  const q = new ImapProvider(imapAccount(old.port, smtp.port), PASS);
  const at = (folderId: string) => q.listMessages({ folderId, limit: 50 }).then((r) => r.items);
  try {
    const victim = (await at('INBOX')).find((m) => m.subject !== 'pending')!;
    await q.remove('INBOX', [victim.id]);
    assert.ok((await at('INBOX')).some((m) => m.subject === 'pending'));
    await q.remove('Trash', [(await at('Trash'))[0]!.id]);
    assert.equal((await at('Trash')).length, 0);
    const d1 = await q.saveDraft(out({ subject: 'v1' }));
    assert.ok(d1);
    await q.saveDraft(out({ subject: 'v2' }), d1);
    assert.deepEqual((await at('Drafts')).map((m) => m.subject), ['v2']);
  } finally { await q.close(); old.imap.close(); }
});
