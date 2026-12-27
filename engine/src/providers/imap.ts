import { randomUUID } from 'node:crypto';
import { ImapFlow, type FetchMessageObject, type ListResponse, type MessageAddressObject, type MessageStructureObject, type SearchObject } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import type {
  AccountConfig, Address, AttachmentData, AttachmentInfo, FlagPatch, Folder, FolderRole, ListQuery,
  MessageFull, MessagePage, MessageRef, MessageSummary, OutgoingMessage, ServerEndpoint,
} from '../../../shared/types.ts';
import { automaticKind } from '../auto.ts';
import { MailError, toMailError } from '../errors.ts';
import { buildMime, mailOptions } from '../mime.ts';
import type { MailProvider, NewMail } from './provider.ts';

const ROLE_BY_USE: Record<string, FolderRole> = {
  '\\Inbox': 'inbox', '\\Sent': 'sent', '\\Drafts': 'drafts', '\\Trash': 'trash', '\\Junk': 'junk', '\\Archive': 'archive', '\\All': 'archive',
};
const ROLE_ORDER: FolderRole[] = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'];
const PREVIEW_BYTES = 2048;

const addrs = (list?: MessageAddressObject[]): Address[] =>
  (list ?? []).filter((a) => a.address).map((a) => ({ name: a.name ?? '', address: a.address! }));

/** A password, or a function that returns a current OAuth access token. */
export type Secret = string | (() => Promise<string>);

export class ImapProvider implements MailProvider {
  private account: AccountConfig;
  private secret: Secret;
  private client?: ImapFlow;
  private connecting?: Promise<ImapFlow>;
  private watcher?: ImapFlow;
  private watchTimer?: NodeJS.Timeout;
  private closed = false;

  constructor(account: AccountConfig, secret: Secret) {
    if (!account.imap || !account.smtp) throw new MailError('invalid', 'IMAP and SMTP servers are required');
    this.account = account;
    this.secret = secret;
  }

  private async newClient(): Promise<ImapFlow> {
    const auth = typeof this.secret === 'string' ? { pass: this.secret } : { accessToken: await this.secret() };
    if (this.closed) throw new MailError('network', 'Account connection is closed');
    const { host, port, security } = this.account.imap!;
    const client = new ImapFlow({
      host, port,
      secure: security === 'tls',
      // STARTTLS chosen by the user must be enforced, otherwise a MITM could strip it.
      doSTARTTLS: security === 'starttls' ? true : security === 'none' ? false : undefined,
      auth: { user: this.account.username, ...auth },
      tls: { rejectUnauthorized: !this.account.allowInvalidCert },
      logger: false, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 5 * 60_000,
    });
    client.on('error', () => { /* surfaced by the failing command; 'close' resets state */ });
    return client;
  }

  private async connection(): Promise<ImapFlow> {
    if (this.closed) throw new MailError('network', 'Account connection is closed');
    if (this.client?.usable) return this.client;
    this.connecting ??= (async () => {
      const client = await this.newClient();
      try {
        await client.connect();
      } catch (e) {
        client.close();
        throw this.fail(e);
      }
      client.on('close', () => { if (this.client === client) this.client = undefined; });
      this.client = client;
      return client;
    })().finally(() => { this.connecting = undefined; });
    return this.connecting;
  }

  /** With OAuth a refused login means the consent was withdrawn, not a wrong password. */
  private fail(e: unknown): MailError {
    const err = toMailError(e);
    return err.code === 'auth' && this.account.oauth ? new MailError('signin', err.message) : err;
  }

  private async run<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    const c = await this.connection();
    try { return await fn(c); } catch (e) { throw toMailError(e); }
  }

  private inFolder<T>(path: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
    return this.run(async (c) => {
      const lock = await c.getMailboxLock(path);
      try { return await fn(c); } finally { lock.release(); }
    });
  }

  async listFolders(): Promise<Folder[]> {
    return this.run(async (c) => {
      const list = await c.list({ statusQuery: { messages: true, unseen: true } });
      return orderFolders(list);
    });
  }

  private async rolePath(role: FolderRole): Promise<string | undefined> {
    return (await this.listFolders()).find((f) => f.role === role)?.id;
  }

  async findByMessageId(folderId: string, messageId: string): Promise<string | undefined> {
    return this.inFolder(folderId, async (c) => {
      const uid = ((await c.search({ header: { 'message-id': messageId } }, { uid: true })) || []).at(-1);
      return uid === undefined ? undefined : String(uid);
    });
  }

  async findReplies(folderId: string, messageId: string): Promise<string[]> {
    return this.inFolder(folderId, async (c) => ((await c.search({ or: [{ header: { 'in-reply-to': messageId } }, { header: { references: messageId } }] }, { uid: true })) || []).slice(-10).map(String));
  }

  async listMessages(q: ListQuery): Promise<MessagePage> {
    return this.inFolder(q.folderId, async (c) => {
      const criteria: SearchObject = {};
      if (q.unreadOnly) criteria.seen = false;
      if (q.flaggedOnly) criteria.flagged = true;
      // Each word must appear somewhere, in any order. A search holds one OR, so words are searched one by one.
      const words = [...(q.search ?? '').matchAll(/"([^"]+)"|([^\s"]+)/g)].map((m) => (m[1] ?? m[2])!).slice(0, 6);
      if (!words.length && !Object.keys(criteria).length) criteria.all = true;
      let found: number[] = [];
      for (const [i, term] of (words.length ? words : [undefined]).entries()) {
        const hits: number[] = (await c.search(term ? { ...criteria, or: [{ subject: term }, { from: term }, { to: term }, { body: term }] } : criteria, { uid: true })) || [];
        const keep = new Set(hits);
        found = i ? found.filter((u) => keep.has(u)) : hits;
        if (!found.length) break;
      }
      const before = q.cursor ? Number(q.cursor) : Infinity;
      const uids = found.filter((u) => u < before).sort((a, b) => b - a);
      const page = uids.slice(0, q.limit);
      if (!page.length) return { items: [] };
      const items = await this.summaries(c, q.folderId, page.join(','));
      return { items, nextCursor: uids.length > page.length ? String(page.at(-1)) : undefined };
    });
  }

  async getSummaries(folderId: string, ids: string[]): Promise<MessageSummary[]> {
    return ids.length ? this.inFolder(folderId, (c) => this.summaries(c, folderId, ids.join(','))) : [];
  }

  private async summaries(c: ImapFlow, folderId: string, range: string): Promise<MessageSummary[]> {
    const msgs = await c.fetchAll(range, { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true }, { uid: true });
    const previews = await this.previews(c, msgs);
    return msgs.map((m) => toSummary(m, folderId, previews.get(m.uid) ?? '')).sort((a, b) => Number(b.id) - Number(a.id));
  }

  /** Fetches only the first bytes of each text part. Messages sharing a part number go in one round trip. */
  private async previews(c: ImapFlow, msgs: FetchMessageObject[]): Promise<Map<number, string>> {
    const byPart = new Map<string, { msg: FetchMessageObject; node: MessageStructureObject }[]>();
    for (const msg of msgs) {
      const node = msg.bodyStructure && textNode(msg.bodyStructure);
      if (!node) continue;
      const part = node.part ?? '1';
      byPart.set(part, [...(byPart.get(part) ?? []), { msg, node }]);
    }
    const out = new Map<number, string>();
    for (const [part, group] of byPart) {
      const nodes = new Map(group.map((g) => [g.msg.uid, g.node]));
      const got = await c.fetchAll([...nodes.keys()].join(','), {
        uid: true, bodyParts: [{ key: part, start: 0, maxLength: PREVIEW_BYTES }],
      }, { uid: true });
      for (const m of got) {
        const raw = m.bodyParts?.get(part) ?? m.bodyParts?.values().next().value;
        const node = nodes.get(m.uid);
        if (raw && node) out.set(m.uid, await decodePreview(raw, node));
      }
    }
    return out;
  }

  private async source(c: ImapFlow, id: string) {
    const m = await c.fetchOne(id, { uid: true, envelope: true, flags: true, bodyStructure: true, internalDate: true, source: true }, { uid: true });
    if (!m || !m.source) throw new MailError('not_found', 'Message not found');
    // keepCidLinks: the UI resolves inline images itself instead of receiving huge data: URLs in the HTML.
    return { m, parsed: await simpleParser(m.source, { keepCidLinks: true } as object) };
  }

  async getMessage(folderId: string, id: string): Promise<MessageFull> {
    return this.inFolder(folderId, async (c) => {
      const { m, parsed } = await this.source(c, id);
      const attachments = parsed.attachments.map((a, i): AttachmentInfo => ({
        id: String(i),
        filename: a.filename || (a.contentType === 'message/rfc822' ? 'message.eml' : `attachment-${i + 1}`),
        mime: a.contentType, size: a.size,
        contentId: a.contentId?.replace(/^<|>$/g, ''),
        inline: !!a.related && !!a.contentId,
      }));
      const refs = parsed.references;
      return {
        ...toSummary(m, folderId, (parsed.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)),
        cc: addrs(m.envelope?.cc), bcc: addrs(m.envelope?.bcc), replyTo: addrs(m.envelope?.replyTo),
        html: parsed.html || undefined, text: parsed.text, attachments,
        hasAttachments: attachments.some((a) => !a.inline),
        messageId: parsed.messageId, references: refs ? (Array.isArray(refs) ? refs : [refs]) : [],
        automatic: automaticKind(parsed.headerLines.map((h) => [h.key, h.line.slice(h.key.length + 1)])),
      };
    });
  }

  async getAttachment(folderId: string, id: string, attachmentId: string): Promise<AttachmentData> {
    return this.inFolder(folderId, async (c) => {
      const { parsed } = await this.source(c, id);
      const a = parsed.attachments[Number(attachmentId)];
      if (!a) throw new MailError('not_found', 'Attachment not found');
      return { filename: a.filename || 'attachment', mime: a.contentType, base64: a.content.toString('base64') };
    });
  }

  async setFlags(folderId: string, ids: string[], patch: FlagPatch): Promise<void> {
    const map = { seen: '\\Seen', flagged: '\\Flagged', answered: '\\Answered' } as const;
    const add: string[] = [], del: string[] = [];
    for (const k of Object.keys(map) as (keyof FlagPatch)[]) if (patch[k] !== undefined) (patch[k] ? add : del).push(map[k]);
    await this.inFolder(folderId, async (c) => {
      const range = ids.join(',');
      if (add.length) await c.messageFlagsAdd(range, add, { uid: true });
      if (del.length) await c.messageFlagsRemove(range, del, { uid: true });
    });
  }

  /**
   * Without UIDPLUS the only way to delete is a plain EXPUNGE, which also destroys every other message already
   * flagged \\Deleted (by another client, say). Unflag those for the duration of the operation.
   */
  private async expunging(c: ImapFlow, ids: string[], op: () => Promise<unknown>): Promise<void> {
    let others: number[] = [];
    if (!c.capabilities.has('UIDPLUS')) {
      const mine = new Set(ids);
      others = ((await c.search({ deleted: true }, { uid: true })) || []).filter((u) => !mine.has(String(u)));
      if (others.length && !await c.messageFlagsRemove(others.join(','), ['\\Deleted'], { uid: true })) throw new MailError('internal', 'The server cannot delete these messages safely');
    }
    try {
      if (!await op()) throw new MailError('internal', 'The server refused to move or delete the messages');
    } finally {
      if (others.length) await c.messageFlagsAdd(others.join(','), ['\\Deleted'], { uid: true });
    }
  }

  async move(folderId: string, ids: string[], targetId: string): Promise<void> {
    if (folderId === targetId) return;
    await this.inFolder(folderId, (c) => this.expunging(c, ids, () => c.messageMove(ids.join(','), targetId, { uid: true })));
  }

  async remove(folderId: string, ids: string[]): Promise<void> {
    const trash = await this.rolePath('trash');
    if (trash && trash !== folderId) return this.move(folderId, ids, trash);
    if (!trash) throw new MailError('invalid', 'No trash folder was found on the server');
    await this.inFolder(folderId, (c) => this.expunging(c, ids, () => c.messageDelete(ids.join(','), { uid: true })));
  }

  private newMessageId(): string {
    return `<${randomUUID()}@${this.account.email.split('@')[1] || 'localhost'}>`;
  }

  private async transport() {
    const { host, port, security }: ServerEndpoint = this.account.smtp!;
    return nodemailer.createTransport({
      host, port, secure: security === 'tls', requireTLS: security === 'starttls', ignoreTLS: security === 'none',
      auth: typeof this.secret === 'string' ? { user: this.account.username, pass: this.secret }
        : { type: 'OAuth2', user: this.account.username, accessToken: await this.secret() },
      tls: { rejectUnauthorized: !this.account.allowInvalidCert },
      connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 120_000,
    });
  }

  async verifySmtp(): Promise<void> {
    const t = await this.transport();
    try { await t.verify(); } catch (e) {
      const err = this.fail(e);
      throw new MailError(err.code, `SMTP: ${err.message}`);
    } finally { t.close(); }
  }

  async send(m: OutgoingMessage): Promise<{ warning?: string }> {
    m = { ...m, messageId: this.newMessageId() };
    const t = await this.transport();
    let warning: string | undefined;
    try {
      const info = await t.sendMail(mailOptions(this.account, m));
      if (info.rejected.length) warning = `Rejected recipients: ${info.rejected.map((r) => String(r)).join(', ')}`;
    } catch (e) { throw this.fail(e); } finally { t.close(); }

    // The message is already out: a failure from here on is a warning, never an error (the user would resend).
    // Gmail and Microsoft file their own copy of anything sent through their SMTP servers.
    if (!/(^|\.)(gmail\.com|googlemail\.com|office365\.com|outlook\.com)$/i.test(this.account.smtp!.host)) {
      try {
        const sent = await this.rolePath('sent');
        if (!sent) throw new Error('no Sent folder');
        const raw = await buildMime(this.account, m, true);
        await this.run((c) => c.append(sent, raw, ['\\Seen']));
      } catch (e) {
        warning = [warning, `Sent, but the copy was not saved to Sent: ${(e as Error).message}`].filter(Boolean).join(' — ');
      }
    }
    return { warning };
  }

  async saveDraft(m: OutgoingMessage, replaces?: MessageRef): Promise<MessageRef | null> {
    const drafts = await this.rolePath('drafts');
    if (!drafts) throw new MailError('not_found', 'No Drafts folder was found on the server');
    const messageId = this.newMessageId();
    const raw = await buildMime(this.account, { ...m, messageId }, true);
    const res = await this.run((c) => c.append(drafts, raw, ['\\Draft', '\\Seen']));
    if (!res) throw new MailError('internal', 'The server refused to save the draft');
    if (replaces) await this.discard(replaces);
    // Servers without UIDPLUS do not report the new UID.
    const uid = res.uid ?? await this.inFolder(drafts, async (c) => ((await c.search({ header: { 'message-id': messageId } }, { uid: true })) || []).at(-1));
    return uid ? { folderId: drafts, id: String(uid) } : null;
  }

  /** Permanently removes a superseded draft. */
  async discard(ref: MessageRef): Promise<void> {
    await this.inFolder(ref.folderId, (c) => this.expunging(c, [ref.id], () => c.messageDelete(ref.id, { uid: true })));
  }

  watch(onNew: (n: NewMail) => void): void {
    let delay = 5_000;
    const start = async () => {
      if (this.closed) return;
      let c: ImapFlow;
      try { c = await this.newClient(); } catch {
        if (this.closed) return;
        this.watchTimer = setTimeout(start, delay);
        this.watchTimer.unref();
        delay = Math.min(delay * 2, 5 * 60_000);
        return;
      }
      this.watcher = c;
      const retry = () => {
        if (this.closed || this.watcher !== c) return;
        this.watcher = undefined;
        this.watchTimer = setTimeout(start, delay);
        this.watchTimer.unref();
        delay = Math.min(delay * 2, 5 * 60_000);
      };
      c.on('close', retry);
      try {
        await c.connect();
        await c.mailboxOpen('INBOX', { readOnly: true });
        delay = 5_000;
        // imapflow only enters IDLE by itself after 15 quiet seconds; ask for it right away.
        const idle = () => void c.idle().catch(() => {});
        c.on('exists', async (e: { path: string; count: number; prevCount: number }) => {
          if (e.count <= e.prevCount) return;
          let latest: NewMail['latest'];
          try {
            const m = await c.fetchOne('*', { envelope: true });
            if (m && m.envelope) latest = { from: m.envelope.from?.[0]?.name || m.envelope.from?.[0]?.address || '', subject: m.envelope.subject ?? '' };
          } catch { /* the notification is still useful without details */ }
          onNew({ folderId: 'INBOX', count: e.count - e.prevCount, latest });
          idle();
        });
        idle();
      } catch { c.close(); retry(); }
    };
    void start();
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.watchTimer);
    this.watcher?.close();
    this.client?.close();
  }
}

function orderFolders(list: ListResponse[]): Folder[] {
  const usable = list.filter((f) => !f.flags.has('\\NonExistent'));
  const roles = new Map<string, FolderRole>();
  for (const f of usable) {
    const role = f.path.toUpperCase() === 'INBOX' ? 'inbox' : ROLE_BY_USE[f.specialUse ?? ''];
    if (role && ![...roles.values()].includes(role)) roles.set(f.path, role);
  }
  const children = new Map<string, ListResponse[]>();
  const paths = new Set(usable.map((f) => f.path));
  for (const f of usable) {
    const parent = f.parentPath && paths.has(f.parentPath) ? f.parentPath : '';
    children.set(parent, [...(children.get(parent) ?? []), f]);
  }
  const rank = (f: ListResponse) => { const r = roles.get(f.path); return r ? ROLE_ORDER.indexOf(r) : ROLE_ORDER.length; };
  const out: Folder[] = [];
  const visit = (parent: string, depth: number) => {
    for (const f of (children.get(parent) ?? []).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))) {
      const selectable = !f.flags.has('\\Noselect');
      if (selectable) out.push({ id: f.path, name: f.name, depth, role: roles.get(f.path), unread: f.status?.unseen ?? 0, total: f.status?.messages ?? 0 });
      visit(f.path, selectable ? depth + 1 : depth);
    }
  };
  visit('', 0);
  return out;
}

function toSummary(m: FetchMessageObject, folderId: string, preview: string): MessageSummary {
  const env = m.envelope;
  const date = [env?.date, m.internalDate, 0].map((d) => new Date(d ?? NaN)).find((d) => !Number.isNaN(+d))!;
  return {
    id: String(m.uid), folderId, ...(env?.messageId ? { messageId: env.messageId } : {}), subject: env?.subject ?? '',
    from: addrs(env?.from)[0] ?? { name: '', address: '' }, to: addrs(env?.to), ...(env?.cc?.length ? { cc: addrs(env.cc) } : {}),
    date: date.toISOString(), preview,
    seen: !!m.flags?.has('\\Seen'), flagged: !!m.flags?.has('\\Flagged'), answered: !!m.flags?.has('\\Answered'),
    hasAttachments: !!m.bodyStructure && hasAttachment(m.bodyStructure),
  };
}

function hasAttachment(n: MessageStructureObject): boolean {
  if (n.disposition === 'attachment') return true;
  return (n.childNodes ?? []).some(hasAttachment);
}

function textNode(n: MessageStructureObject): MessageStructureObject | undefined {
  const all: MessageStructureObject[] = [];
  const walk = (x: MessageStructureObject) => { if (x.childNodes) x.childNodes.forEach(walk); else if (x.disposition !== 'attachment') all.push(x); };
  walk(n);
  return all.find((x) => x.type === 'text/plain') ?? all.find((x) => x.type === 'text/html');
}

/** Decodes a possibly truncated body part by handing mailparser a minimal message. */
async function decodePreview(raw: Buffer, node: MessageStructureObject): Promise<string> {
  const charset = String(node.parameters?.charset ?? 'utf-8').replace(/[^\w.:-]/g, '');
  let body = raw;
  if (node.encoding === 'base64') {
    const clean = raw.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '');
    body = Buffer.from(clean.slice(0, clean.length - (clean.length % 4)));
  }
  const head = `Content-Type: ${node.type}; charset=${charset}\r\nContent-Transfer-Encoding: ${node.encoding ?? '7bit'}\r\n\r\n`;
  try {
    const p = await simpleParser(Buffer.concat([Buffer.from(head), body]));
    return (p.text ?? '').replace(/\uFFFD+$/, '').replace(/\[[a-z]+:[^\]\s]*\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
  } catch { return ''; }
}
