/** Exchange Web Services (SOAP) provider for on-premises Exchange 2013 SP1 and later. */
import http from 'node:http';
import https from 'node:https';
import type { Socket } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { XMLParser } from 'fast-xml-parser';
import type {
  AccountConfig, Address, AttachmentData, AttachmentInfo, ErrorCode, FlagPatch, Folder, FolderRole, ListQuery,
  MessageFull, MessagePage, MessageRef, MessageSummary, OutgoingMessage,
} from '../../../shared/types.ts';
import { automaticKind } from '../auto.ts';
import { MailError, toMailError } from '../errors.ts';
import { buildMime } from '../mime.ts';
import { channelBindingHash, parseLogin, parseType2, type1Message, type3Message } from './ntlm.ts';
import type { MailProvider, NewMail } from './provider.ts';

// ---------- XML ----------
const MESSAGES_NS = 'http://schemas.microsoft.com/exchange/services/2006/messages';
const TYPES_NS = 'http://schemas.microsoft.com/exchange/services/2006/types';
const NOT_XML = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const esc = (v: string) => v.replace(NOT_XML, '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (all, hex, dec, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

class XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[] = [];
  text = '';
  constructor(name: string, attrs: Record<string, string> = {}) { this.name = name; this.attrs = attrs; }

  /** First descendant along a path of element names. */
  at(...path: string[]): XmlNode | undefined {
    let node: XmlNode | undefined = this;
    for (const name of path) node = node?.children.find((c) => c.name === name);
    return node;
  }
  value(...path: string[]): string { return this.at(...path)?.text ?? ''; }
  all(name: string): XmlNode[] { return this.children.filter((c) => c.name === name); }
  find(name: string): XmlNode | undefined {
    for (const c of this.children) {
      const hit = c.name === name ? c : c.find(name);
      if (hit) return hit;
    }
    return undefined;
  }
}

// preserveOrder keeps the server's sort order across mixed item types. Entities are decoded here,
// because the parser caps the number of expansions and an escaped HTML body easily exceeds it.
const parser = new XMLParser({
  preserveOrder: true, removeNSPrefix: true, ignoreAttributes: false, attributeNamePrefix: '',
  parseTagValue: false, parseAttributeValue: false, trimValues: false, processEntities: false,
});

type RawNode = Record<string, unknown>;
function parseXml(xml: string): XmlNode {
  const build = (into: XmlNode, raw: RawNode[]) => {
    for (const entry of raw) {
      if ('#text' in entry) { into.text += decode(String(entry['#text'])); continue; }
      const name = Object.keys(entry).find((k) => k !== ':@');
      if (!name || name.startsWith('?')) continue;
      const attrs = Object.entries((entry[':@'] ?? {}) as Record<string, unknown>).map(([k, v]) => [k, decode(String(v))]);
      const node = new XmlNode(name, Object.fromEntries(attrs));
      build(node, entry[name] as RawNode[]);
      into.children.push(node);
    }
    return into;
  };
  return build(new XmlNode(''), parser.parse(xml) as RawNode[]);
}

// ---------- Errors ----------
const CODES: [ErrorCode, RegExp][] = [
  ['not_found', /^Error(ItemNotFound|FolderNotFound|ParentFolderNotFound|ToFolderNotFound|AttachmentNotFound|CannotFindAttachment|InvalidAttachmentId|NonExistentMailbox)$/],
  ['auth', /^Error(AccessDenied|AccountDisabled|PasswordExpired|PasswordChangeRequired|LogonFailure)$/],
  ['network', /^Error(ServerBusy|TimeoutExpired|MailboxStoreUnavailable|MailboxMoveInProgress|ConnectionFailed|InternalServerTransientError|TooManyObjectsOpened|ExceededConnectionCount|MailboxFailover|ADUnavailable)$/],
  ['invalid', /^Error(SendAsDenied|InvalidRecipients|MessageSizeExceeded|QuotaExceeded|MissingRecipients|InvalidId.*|UnsupportedMimeConversion|MoveCopyFailed|CannotDeleteObject|InvalidServerVersion)$/],
];
function ewsError(code: string, text: string): MailError {
  const kind = CODES.find(([, re]) => re.test(code))?.[0] ?? 'internal';
  return new MailError(kind, `${text || 'Exchange refused the request'}${code ? ` (${code})` : ''}`);
}

const failed = (r: XmlNode) => r.attrs.ResponseClass === 'Error' || r.value('ResponseCode') === 'ErrorBatchProcessingStopped';
const responseError = (r: XmlNode) => ewsError(r.value('ResponseCode'), r.value('MessageText'));
function ok(r: XmlNode | undefined): XmlNode {
  if (!r) throw new MailError('internal', 'Exchange returned an empty response');
  if (failed(r)) throw responseError(r);
  return r;
}

// ---------- Transport ----------
const MAX_CONNECTIONS = 3;
/** Reuse sockets for less time than IIS (120 s) and most load balancers keep them. */
const SOCKET_IDLE_MS = 50_000;
/** Fail fast after a rejected login, so parallel or repeated calls cannot lock the domain account. */
const AUTH_COOLDOWN_MS = 30_000;
const MAX_BUSY_WAIT_MS = 5_000;

interface Reply { status: number; authenticate: string; body: string; socket: Socket }

/** One keep-alive socket at a time: NTLM authenticates the TCP connection, not the request. */
class Connection {
  agent: http.Agent;
  authenticated?: Socket;
  used = false;
  lastUsed = 0;
  private secure: boolean;
  constructor(secure: boolean) { this.secure = secure; this.agent = this.newAgent(); }

  private newAgent(): http.Agent {
    const options = { keepAlive: true, maxSockets: 1 };
    // Without session resumption the peer certificate is always available for channel binding.
    return this.secure ? new https.Agent({ ...options, maxCachedSessions: 0 }) : new http.Agent(options);
  }
  reset(): void {
    this.agent.destroy();
    this.agent = this.newAgent();
    this.authenticated = undefined;
    this.used = false;
  }
}

export function normalizeEwsUrl(input: string): URL {
  const text = input.trim();
  let url: URL;
  try { url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { throw new MailError('invalid', 'Invalid Exchange server address'); }
  if (!/^https?:$/.test(url.protocol) || !url.hostname) throw new MailError('invalid', 'The Exchange address must start with https://');
  if (/^\/(ews\/?)?$/i.test(url.pathname)) url.pathname = '/EWS/Exchange.asmx';
  url.username = url.password = url.hash = '';
  return url;
}

const isLoopback = (host: string) => host === 'localhost' || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);

class EwsTransport {
  private url: URL;
  private account: AccountConfig;
  private password: string;
  private timeoutMs: number;
  private idle: Connection[] = [];
  private all = new Set<Connection>();
  private active = 0;
  private waiters: (() => void)[] = [];
  /** Until one login has succeeded only a single connection is opened. */
  private limit = 1;
  private rejected?: { error: MailError; at: number };
  private closed = false;

  constructor(account: AccountConfig, password: string, timeoutMs: number) {
    this.url = normalizeEwsUrl(account.ews!.url);
    if (account.ews!.auth === 'basic' && this.url.protocol === 'http:' && !isLoopback(this.url.hostname)) {
      throw new MailError('invalid', 'Basic authentication needs an https:// address');
    }
    this.account = account;
    this.password = password;
    this.timeoutMs = timeoutMs;
  }

  close(): void {
    this.closed = true;
    for (const c of this.all) c.agent.destroy();
    this.wake();
  }

  /** Posts one SOAP operation and returns its response messages. */
  async call(action: string, body: string): Promise<XmlNode[]> {
    const envelope = Buffer.from('<?xml version="1.0" encoding="utf-8"?>'
      + `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="${MESSAGES_NS}" xmlns:t="${TYPES_NS}">`
      + '<soap:Header><t:RequestServerVersion Version="Exchange2013_SP1"/></soap:Header>'
      + `<soap:Body>${body}</soap:Body></soap:Envelope>`);
    for (let attempt = 0; ; attempt++) {
      const reply = await this.post(action, envelope);
      const { result, busyMs } = readReply(reply, action);
      if (result) return result;
      // ErrorServerBusy is raised before the operation runs, so repeating it is safe even for sending.
      if (attempt > 0) throw ewsError('ErrorServerBusy', 'The Exchange server is busy; try again shortly');
      await new Promise((r) => setTimeout(r, Math.min(busyMs || 1000, MAX_BUSY_WAIT_MS)));
    }
  }

  private async post(action: string, body: Buffer): Promise<Reply> {
    const conn = await this.acquire();
    try {
      // A message must never be sent twice, so it goes over a new socket that cannot have gone stale.
      if (action === 'CreateItem' || Date.now() - conn.lastUsed > SOCKET_IDLE_MS) conn.reset();
      const reused = conn.used;
      conn.used = true;
      let reply: Reply;
      try {
        reply = await this.exchange(conn, action, body);
      } catch (e) {
        const stale = reused && /ECONNRESET|EPIPE/.test((e as NodeJS.ErrnoException).code ?? '');
        if (!stale || !/^(Get|Find|Update)/.test(action)) throw e;
        conn.reset();
        conn.used = true;
        reply = await this.exchange(conn, action, body);
      }
      if (reply.status === 401) throw this.loginError(reply);
      this.limit = MAX_CONNECTIONS;
      conn.lastUsed = Date.now();
      return reply;
    } catch (e) {
      conn.reset();
      if (this.closed) throw new MailError('network', 'Account connection is closed');
      const error = toMailError(e);
      if (error.code === 'auth') this.rejected = { error, at: Date.now() };
      throw error;
    } finally {
      this.active--;
      this.idle.push(conn);
      if (this.closed) conn.agent.destroy();
      this.wake();
    }
  }

  private async acquire(): Promise<Connection> {
    while (!this.closed && this.active >= this.limit) await new Promise<void>((r) => this.waiters.push(r));
    if (this.closed) throw new MailError('network', 'Account connection is closed');
    if (this.rejected && Date.now() - this.rejected.at < AUTH_COOLDOWN_MS) throw this.rejected.error;
    this.active++;
    const conn = this.idle.pop() ?? new Connection(this.url.protocol === 'https:');
    this.all.add(conn);
    return conn;
  }
  private wake(): void { for (const w of this.waiters.splice(0)) w(); }

  private loginError(reply: Reply): MailError {
    const wanted = this.account.ews!.auth === 'basic' ? /\bBasic\b/i : /\b(NTLM|Negotiate)\b/i;
    if (reply.authenticate && !wanted.test(reply.authenticate)) {
      const other = this.account.ews!.auth === 'basic' ? 'NTLM' : 'Basic';
      return new MailError('auth', `The Exchange server does not offer this sign-in method; try ${other}`);
    }
    return new MailError('auth', 'Exchange rejected the user name or password');
  }

  private async exchange(conn: Connection, action: string, body: Buffer): Promise<Reply> {
    if (this.account.ews!.auth === 'basic') {
      const { username, domain } = parseLogin(this.account.username, this.account.ews!.domain);
      const user = domain ? `${domain}\\${username}` : username;
      return this.request(conn, action, body, `Basic ${Buffer.from(`${user}:${this.password}`).toString('base64')}`);
    }
    if (conn.authenticated && !conn.authenticated.destroyed) {
      const reply = await this.request(conn, action, body);
      if (reply.status !== 401) return reply;
    }
    return this.ntlm(conn, action, body);
  }

  private async ntlm(conn: Connection, action: string, body: Buffer): Promise<Reply> {
    conn.authenticated = undefined;
    const type1 = type1Message();
    let scheme = 'NTLM';
    const start = () => this.request(conn, action, Buffer.alloc(0), `${scheme} ${type1.toString('base64')}`);
    const token = (r: Reply) => new RegExp(`(?:^|,)\\s*${scheme}\\s+([A-Za-z0-9+/=]+)`, 'i').exec(r.authenticate)?.[1];
    let first = await start();
    if (first.status === 401 && !token(first) && !/\bNTLM\b/i.test(first.authenticate) && /\bNegotiate\b/i.test(first.authenticate)) {
      // Windows also accepts bare NTLM tokens under Negotiate.
      scheme = 'Negotiate';
      first = await start();
    }
    const challenge = token(first);
    if (first.status !== 401 || !challenge) return first;

    const cert = 'getPeerCertificate' in first.socket ? (first.socket as TLSSocket).getPeerCertificate().raw : undefined;
    const type3 = type3Message(type1, parseType2(Buffer.from(challenge, 'base64')), {
      ...parseLogin(this.account.username, this.account.ews!.domain), password: this.password,
    }, { targetName: `HTTP/${this.url.hostname}`, channelBinding: cert && channelBindingHash(cert) });
    const reply = await this.request(conn, action, body, `${scheme} ${type3.toString('base64')}`, first.socket);
    if (reply.status !== 401) conn.authenticated = reply.socket;
    return reply;
  }

  /** `on`: the socket that must carry the request. */
  private request(conn: Connection, action: string, body: Buffer, authorization?: string, on?: Socket): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const secure = this.url.protocol === 'https:';
      const req = (secure ? https : http).request(this.url, {
        method: 'POST', agent: conn.agent, timeout: this.timeoutMs,
        ...(secure ? { rejectUnauthorized: !this.account.allowInvalidCert } : {}),
        headers: {
          'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': body.length, Accept: 'text/xml', 'User-Agent': 'si-mail',
          SOAPAction: `"${MESSAGES_NS}/${action}"`, ...(authorization ? { Authorization: authorization } : {}),
        },
      });
      let socket: Socket;
      req.on('socket', (s) => {
        socket = s;
        if (on && s !== on) req.destroy(new MailError('network', 'The connection was closed during NTLM sign-in; a proxy may be blocking it'));
      });
      req.on('timeout', () => req.destroy(new MailError('network', 'The Exchange server timed out')));
      req.on('error', reject);
      req.on('response', (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => resolve({
          status: res.statusCode ?? 0, authenticate: res.headers['www-authenticate'] ?? '', body: Buffer.concat(chunks).toString('utf8'), socket,
        }));
      });
      req.end(body);
    });
  }
}

function readReply(reply: Reply, action: string): { result?: XmlNode[]; busyMs?: number } {
  const { status } = reply;
  let body: XmlNode | undefined;
  if (/^\uFEFF?\s*</.test(reply.body)) {
    try { body = parseXml(reply.body).at('Envelope', 'Body'); } catch { /* not SOAP, reported below */ }
  }
  const fault = body?.at('Fault');
  if (fault) {
    const code = fault.find('ResponseCode')?.text || fault.value('faultcode').replace(/^.*:/, '');
    if (code === 'ErrorServerBusy') {
      const wait = fault.at('detail', 'MessageXml')?.children.find((v) => v.attrs.Name === 'BackOffMilliseconds');
      return { busyMs: Number(wait?.text) || 0 };
    }
    throw ewsError(code, fault.value('faultstring'));
  }
  const messages = body?.at(`${action}Response`, 'ResponseMessages');
  if (messages) return { result: messages.children };
  if (status === 403 || status === 440) throw new MailError('auth', `Exchange denied access to EWS for this account (HTTP ${status})`);
  if (status === 413) throw new MailError('invalid', 'The message is larger than the Exchange server accepts');
  if (status === 502 || status === 503 || status === 504) throw new MailError('network', `The Exchange server is unavailable (HTTP ${status})`);
  throw new MailError('invalid', `This address did not answer as Exchange Web Services (HTTP ${status})`);
}

// ---------- Request fragments ----------
const field = (uri: string) => `<t:FieldURI FieldURI="${uri}"/>`;
const extended = (tag: string, type: string) => `<t:ExtendedFieldURI PropertyTag="${tag}" PropertyType="${type}"/>`;
const itemIds = (ids: string[]) => `<m:ItemIds>${ids.map((id) => `<t:ItemId Id="${esc(id)}"/>`).join('')}</m:ItemIds>`;
const distinguished = (id: string) => `<t:DistinguishedFolderId Id="${id}"/>`;
const folderRef = (id: string) => `<t:FolderId Id="${esc(id)}"/>`;
const shape = (tag: string, props: string, extra = '') =>
  `<m:${tag}><t:BaseShape>IdOnly</t:BaseShape>${extra}<t:AdditionalProperties>${props}</t:AdditionalProperties></m:${tag}>`;
const mailboxes = (list: Address[]) => list.map((a) =>
  `<t:Mailbox>${a.name ? `<t:Name>${esc(a.name)}</t:Name>` : ''}<t:EmailAddress>${esc(a.address)}</t:EmailAddress></t:Mailbox>`).join('');
const isEqualTo = (path: string, value: string) =>
  `<t:IsEqualTo>${path}<t:FieldURIOrConstant><t:Constant Value="${value}"/></t:FieldURIOrConstant></t:IsEqualTo>`;

const PR_LAST_VERB = '0x1081';
const PR_LAST_VERB_TIME = '0x1082';
const PR_ICON_INDEX = '0x1080';
const PR_FLAG_STATUS = '0x1090';
const PR_HIDDEN = '0x10F4';
/** PidTagSentRepresentingSmtpAddress: the real address when From is a legacy Exchange DN. */
const PR_FROM_SMTP = '0x5D02';

const LIST_PROPS = ['item:Subject', 'item:DateTimeReceived', 'item:DateTimeSent', 'item:DateTimeCreated', 'item:HasAttachments', 'item:IsDraft',
  'item:DisplayTo', 'item:Flag', 'item:Preview', 'message:From', 'message:IsRead'].map(field).join('')
  + extended(PR_LAST_VERB, 'Integer') + extended(PR_FROM_SMTP, 'String');
const ITEM_PROPS = ['item:Subject', 'item:DateTimeReceived', 'item:DateTimeSent', 'item:DateTimeCreated', 'item:HasAttachments', 'item:IsDraft',
  'item:DisplayTo', 'item:Flag', 'item:Body', 'item:TextBody', 'item:Attachments'].map(field).join('')
  + extended(PR_LAST_VERB, 'Integer') + extended(PR_FROM_SMTP, 'String');
const MESSAGE_PROPS = ['message:From', 'message:Sender', 'message:ToRecipients', 'message:CcRecipients', 'message:BccRecipients', 'message:ReplyTo',
  'message:InternetMessageId', 'message:References', 'message:IsRead', 'item:InternetMessageHeaders'].map(field).join('');

/** AQS terms for free text. Words are quoted when they contain anything the query language would interpret. */
export function aqs(q: Pick<ListQuery, 'search' | 'unreadOnly' | 'flaggedOnly'>): string {
  const words = (q.search ?? '').replace(NOT_XML, ' ').replace(/["“”„]/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const terms = words.map((w) => (/^[\p{L}\p{N}][\p{L}\p{N}\p{M}_]*$/u.test(w) && !/^(AND|OR|NOT)$/.test(w) ? w : `"${w}"`));
  if (!terms.length) return '';
  if (q.unreadOnly) terms.push('isread:false');
  if (q.flaggedOnly) terms.push('isflagged:true');
  return terms.join(' ');
}

// ---------- Response mapping ----------
function address(mailbox: XmlNode | undefined, smtp = ''): Address {
  const raw = mailbox?.value('EmailAddress') ?? '';
  const addr = raw.includes('@') ? raw : smtp;
  return { name: mailbox?.value('Name') ?? '', address: addr };
}
const addresses = (item: XmlNode, name: string) => (item.at(name)?.all('Mailbox') ?? []).map((m) => address(m));

function extendedValue(node: XmlNode, tag: string): string {
  const hit = node.all('ExtendedProperty').find((p) => Number(p.at('ExtendedFieldURI')?.attrs.PropertyTag) === Number(tag));
  return hit?.value('Value') ?? '';
}
const isoDate = (s: string) => {
  const t = Date.parse(s);
  return new Date(Number.isNaN(t) ? 0 : t).toISOString();
};
const itemDate = (i: XmlNode) => isoDate(i.value('DateTimeReceived') || i.value('DateTimeSent') || i.value('DateTimeCreated'));
/** Items without a read state (e.g. calendar items) are never "unread". */
const isSeen = (i: XmlNode) => i.value('IsRead') !== 'false';
const collapse = (s: string, max: number) => s.replace(/\s+/g, ' ').trim().slice(0, max);

function attachmentInfo(a: XmlNode, html: string): AttachmentInfo {
  const isItem = a.name === 'ItemAttachment';
  const contentId = a.value('ContentId').replace(/^<|>$/g, '') || undefined;
  const name = a.value('Name') || 'attachment';
  // Exchange sets IsInline loosely; only parts the body really shows may be hidden from the attachment list.
  const shown = !!contentId && (html.includes(`cid:${contentId}`) || html.includes(`cid:${encodeURIComponent(contentId)}`));
  return {
    id: a.at('AttachmentId')?.attrs.Id ?? '',
    filename: isItem ? emlName(name) : name,
    mime: isItem ? 'message/rfc822' : a.value('ContentType') || 'application/octet-stream',
    size: Number(a.value('Size')) || 0,
    ...(contentId ? { contentId } : {}),
    inline: !isItem && shown,
  };
}
const emlName = (name: string) => (/\.eml$/i.test(name) ? name : `${name}.eml`);

// ---------- Provider ----------
const ROLE_IDS: [string, FolderRole][] = [['inbox', 'inbox'], ['drafts', 'drafts'], ['sentitems', 'sent'], ['junkemail', 'junk'], ['deleteditems', 'trash']];
const ROLE_ORDER: FolderRole[] = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'];
const ARCHIVE_NAMES = /^(archive|الأرشيف|أرشيف|الارشيف|ارشيف)$/i;
const FOLDER_PAGE = 500;
const BATCH = 100;
const MAX_PAGE = 200;
const POLL_ITEMS = 50;
const MAX_BACKOFF_MS = 15 * 60_000;

export interface EwsOptions { pollMs?: number; timeoutMs?: number }
interface RawFolder { id: string; parentId: string; mail: boolean; name: string; unread: number; total: number }

export class EwsProvider implements MailProvider {
  private account: AccountConfig;
  private transport: EwsTransport;
  private pollMs: number;
  private roleCache?: Promise<Map<string, FolderRole>>;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(account: AccountConfig, password: string, options: EwsOptions = {}) {
    if (!account.ews) throw new MailError('invalid', 'The Exchange server address is required');
    this.account = account;
    this.transport = new EwsTransport(account, password, options.timeoutMs ?? 60_000);
    this.pollMs = options.pollMs ?? 60_000;
  }

  // ----- Folders -----
  /** Folder id → role, for the folders that exist. */
  private roles(): Promise<Map<string, FolderRole>> {
    this.roleCache ??= this.loadRoles().catch((e) => { this.roleCache = undefined; throw e; });
    return this.roleCache;
  }

  private async loadRoles(): Promise<Map<string, FolderRole>> {
    const get = (ids: string[]) => this.transport.call('GetFolder',
      `<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape><m:FolderIds>${ids.map(distinguished).join('')}</m:FolderIds></m:GetFolder>`);
    const idOf = (r: XmlNode | undefined) => (r && !failed(r) ? r.at('Folders')?.children[0]?.at('FolderId')?.attrs.Id : undefined);
    const roles = new Map<string, FolderRole>();
    const known = await get(ROLE_IDS.map(([id]) => id));
    ok(known[0]);
    ROLE_IDS.forEach(([, role], i) => { const id = idOf(known[i]); if (id) roles.set(id, role); });
    try {
      // Asked separately: servers whose schema lacks this id reject the whole request.
      const id = idOf((await get(['archive']))[0]);
      if (id && !roles.has(id)) roles.set(id, 'archive');
    } catch (e) {
      if (/^(auth|network|tls|handshake)$/.test(toMailError(e).code)) throw e;
    }
    return roles;
  }

  private async folderId(role: FolderRole): Promise<string | undefined> {
    for (const [id, r] of await this.roles()) if (r === role) return id;
    return undefined;
  }

  async listFolders(): Promise<Folder[]> {
    const roles = new Map(await this.roles());
    const raw: RawFolder[] = [];
    for (let offset = 0; ;) {
      const props = ['folder:ParentFolderId', 'folder:FolderClass', 'folder:DisplayName', 'folder:TotalCount', 'folder:UnreadCount'].map(field).join('');
      const [response] = await this.transport.call('FindFolder', `<m:FindFolder Traversal="Deep">${shape('FolderShape', props + extended(PR_HIDDEN, 'Boolean'))}`
        + `<m:IndexedPageFolderView MaxEntriesReturned="${FOLDER_PAGE}" Offset="${offset}" BasePoint="Beginning"/>`
        + `<m:ParentFolderIds>${distinguished('msgfolderroot')}</m:ParentFolderIds></m:FindFolder>`);
      const root = ok(response).at('RootFolder');
      const page = root?.at('Folders')?.children ?? [];
      for (const f of page) {
        const cls = f.value('FolderClass');
        raw.push({
          id: f.at('FolderId')?.attrs.Id ?? '', parentId: f.at('ParentFolderId')?.attrs.Id ?? '', name: f.value('DisplayName'),
          mail: f.name === 'Folder' && (!cls || /^IPF\.Note(\.|$)/i.test(cls)) && extendedValue(f, PR_HIDDEN) !== 'true',
          unread: Number(f.value('UnreadCount')) || 0, total: Number(f.value('TotalCount')) || 0,
        });
      }
      if (!page.length || root?.attrs.IncludesLastItemInRange !== 'false') break;
      offset = Number(root.attrs.IndexedPagingOffset) || offset + page.length;
    }

    const byId = new Map(raw.map((f) => [f.id, f]));
    /** Nearest ancestor that is itself shown; '' for the top level. */
    const parentOf = (f: RawFolder) => {
      let p = byId.get(f.parentId);
      while (p && !p.mail) p = byId.get(p.parentId);
      return p?.id ?? '';
    };
    const children = new Map<string, RawFolder[]>();
    for (const f of raw.filter((x) => x.mail)) {
      const parent = parentOf(f);
      children.set(parent, [...(children.get(parent) ?? []), f]);
    }
    if (![...roles.values()].includes('archive')) {
      const archive = children.get('')?.find((f) => ARCHIVE_NAMES.test(f.name.trim()) && !roles.has(f.id));
      if (archive) roles.set(archive.id, 'archive');
    }
    const rank = (f: RawFolder) => { const r = roles.get(f.id); return r ? ROLE_ORDER.indexOf(r) : ROLE_ORDER.length; };
    const out: Folder[] = [];
    const visit = (parent: string, depth: number) => {
      const list = children.get(parent) ?? [];
      list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
      for (const f of list) {
        const role = roles.get(f.id);
        out.push({ id: f.id, name: f.name, depth, ...(role ? { role } : {}), unread: f.unread, total: f.total });
        visit(f.id, depth + 1);
      }
    };
    visit('', 0);
    return out;
  }

  // ----- Reading -----
  private async findItems(folderId: string, props: string, offset: number, limit: number, q: Partial<ListQuery> = {}) {
    const query = aqs(q);
    // The schema allows either QueryString or Restriction to take effect, never both.
    const tests = query ? [] : [
      ...(q.unreadOnly ? [isEqualTo(field('message:IsRead'), 'false')] : []),
      ...(q.flaggedOnly ? [isEqualTo(extended(PR_FLAG_STATUS, 'Integer'), '2')] : []),
    ];
    const restriction = tests.length > 1 ? `<t:And>${tests.join('')}</t:And>` : tests[0];
    const [response] = await this.transport.call('FindItem', `<m:FindItem Traversal="Shallow">${shape('ItemShape', props)}`
      + `<m:IndexedPageItemView MaxEntriesReturned="${limit}" Offset="${offset}" BasePoint="Beginning"/>`
      + (restriction ? `<m:Restriction>${restriction}</m:Restriction>` : '')
      + `<m:SortOrder><t:FieldOrder Order="Descending">${field('item:DateTimeReceived')}</t:FieldOrder></m:SortOrder>`
      + `<m:ParentFolderIds>${folderRef(folderId)}</m:ParentFolderIds>`
      + (query ? `<m:QueryString>${esc(query)}</m:QueryString>` : '') + '</m:FindItem>');
    const root = ok(response).at('RootFolder');
    const items = root?.at('Items')?.children ?? [];
    const more = items.length > 0 && root?.attrs.IncludesLastItemInRange === 'false';
    return { items, next: more ? Number(root.attrs.IndexedPagingOffset) || offset + items.length : undefined };
  }

  private getItems(ids: string[], props: string, extra = ''): Promise<XmlNode[]> {
    return this.transport.call('GetItem', `<m:GetItem>${shape('ItemShape', props, extra)}${itemIds(ids)}</m:GetItem>`);
  }

  async findByMessageId(folderId: string, messageId: string): Promise<string | undefined> {
    const [response] = await this.transport.call('FindItem', `<m:FindItem Traversal="Shallow">${shape('ItemShape', field('item:Subject'))}`
      + '<m:IndexedPageItemView MaxEntriesReturned="1" Offset="0" BasePoint="Beginning"/>'
      + `<m:Restriction>${isEqualTo(field('message:InternetMessageId'), esc(messageId))}</m:Restriction>`
      + `<m:ParentFolderIds>${folderRef(folderId)}</m:ParentFolderIds></m:FindItem>`);
    return ok(response).at('RootFolder')?.at('Items')?.children[0]?.at('ItemId')?.attrs.Id;
  }

  async findReplies(folderId: string, messageId: string): Promise<string[]> {
    const [response] = await this.transport.call('FindItem', `<m:FindItem Traversal="Shallow">${shape('ItemShape', field('item:Subject'))}`
      + '<m:IndexedPageItemView MaxEntriesReturned="10" Offset="0" BasePoint="Beginning"/>'
      + `<m:Restriction>${isEqualTo(field('item:InReplyTo'), esc(messageId))}</m:Restriction>`
      + `<m:ParentFolderIds>${folderRef(folderId)}</m:ParentFolderIds></m:FindItem>`);
    return (ok(response).at('RootFolder')?.at('Items')?.children ?? []).flatMap((i) => i.at('ItemId')?.attrs.Id ?? []);
  }

  async listMessages(q: ListQuery): Promise<MessagePage> {
    if (q.cursor && !/^\d{1,9}$/.test(q.cursor)) throw new MailError('invalid', 'Invalid page cursor');
    const limit = Math.min(Math.max(1, Math.trunc(q.limit) || 1), MAX_PAGE);
    const { items, next } = await this.findItems(q.folderId, LIST_PROPS, Math.max(0, Number(q.cursor ?? 0) - Math.max(0, Math.trunc(q.removed ?? 0))), limit, q);
    const summaries = items.map((i) => this.summary(i, q.folderId))
      // The search index can lag behind recent flag changes.
      .filter((m) => !(q.unreadOnly && m.seen) && !(q.flaggedOnly && !m.flagged));
    await this.addRecipients(summaries);
    return { items: summaries, ...(next !== undefined ? { nextCursor: String(next) } : {}) };
  }

  async getSummaries(folderId: string, ids: string[]): Promise<MessageSummary[]> {
    const props = LIST_PROPS + field('item:ParentFolderId') + field('message:InternetMessageId') + field('message:ToRecipients') + field('message:CcRecipients');
    const summaries: MessageSummary[] = [];
    for (let i = 0; i < ids.length; i += MAX_PAGE) {
      const responses = await this.getItems(ids.slice(i, i + MAX_PAGE), props);
      for (const response of responses) {
        if (failed(response) && responseError(response).code === 'not_found') continue;
        const item = ok(response).at('Items')?.children[0];
        const parent = item?.at('ParentFolderId')?.attrs.Id;
        if (!item || (parent && parent !== folderId)) continue;
        const summary = this.summary(item, folderId);
        const to = addresses(item, 'ToRecipients');
        const messageId = item.value('InternetMessageId').trim();
        const cc = addresses(item, 'CcRecipients');
        summaries.push({ ...summary, to: to.length ? to : summary.to, ...(cc.length ? { cc } : {}), ...(messageId ? { messageId } : {}) });
      }
    }
    return summaries;
  }

  /** FindItem cannot return recipients and gives only the sender's name; without this step the list still works. */
  private async addRecipients(list: MessageSummary[]): Promise<void> {
    if (!list.length) return;
    let responses: XmlNode[];
    try {
      responses = await this.getItems(list.map((m) => m.id), field('message:From') + field('message:ToRecipients') + field('message:CcRecipients') + field('message:InternetMessageId') + extended(PR_FROM_SMTP, 'String'));
    } catch { return; }
    // Responses come back in request order.
    list.forEach((target, i) => {
      const r = responses[i];
      const item = r && !failed(r) ? r.at('Items')?.children[0] : undefined;
      if (!item) return;
      if (item.at('From')) target.from = this.sender(item);
      const to = addresses(item, 'ToRecipients');
      if (to.length) target.to = to;
      const cc = addresses(item, 'CcRecipients');
      if (cc.length) target.cc = cc;
      const messageId = item.value('InternetMessageId').trim();
      if (messageId) target.messageId = messageId;
    });
  }

  private sender(item: XmlNode): Address {
    const mailbox = item.at('From', 'Mailbox') ?? item.at('Sender', 'Mailbox');
    if (!mailbox && item.value('IsDraft') === 'true') return { name: this.account.name, address: this.account.email };
    return address(mailbox, extendedValue(item, PR_FROM_SMTP));
  }

  private summary(item: XmlNode, folderId: string): MessageSummary {
    const verb = Number(extendedValue(item, PR_LAST_VERB));
    return {
      id: item.at('ItemId')?.attrs.Id ?? '', folderId,
      subject: item.value('Subject'),
      from: this.sender(item),
      to: item.value('DisplayTo').split(';').map((n) => n.trim()).filter(Boolean).map((name) => ({ name, address: name.includes('@') ? name : '' })),
      date: itemDate(item),
      preview: collapse(item.value('Preview'), 200),
      seen: isSeen(item),
      flagged: item.value('Flag', 'FlagStatus') === 'Flagged',
      answered: verb >= 102 && verb <= 104,
      hasAttachments: item.value('HasAttachments') === 'true',
    };
  }

  async getMessage(folderId: string, id: string): Promise<MessageFull> {
    const bodyType = '<t:BodyType>HTML</t:BodyType>';
    let [response] = await this.getItems([id], ITEM_PROPS + MESSAGE_PROPS, bodyType);
    // Item types that are not messages may refuse message properties.
    if (response && failed(response) && /^ErrorInvalidProperty/.test(response.value('ResponseCode'))) {
      [response] = await this.getItems([id], ITEM_PROPS, bodyType);
    }
    const item = ok(response).at('Items')?.children[0];
    if (!item) throw new MailError('not_found', 'Message not found');
    const body = item.at('Body');
    const isHtml = body?.attrs.BodyType !== 'Text';
    const html = isHtml ? body?.text : undefined;
    const text = item.value('TextBody') || (isHtml ? '' : body?.text ?? '');
    const attachments = (item.at('Attachments')?.children ?? [])
      .filter((a) => a.name === 'FileAttachment' || a.name === 'ItemAttachment').map((a) => attachmentInfo(a, html ?? ''));
    const summary = this.summary(item, folderId);
    const to = addresses(item, 'ToRecipients');
    const messageId = item.value('InternetMessageId').trim();
    const automatic = automaticKind((item.at('InternetMessageHeaders')?.children ?? []).map((h) => [h.attrs.HeaderName ?? '', h.text]));
    return {
      ...summary, id,
      to: to.length ? to : summary.to,
      preview: collapse(text, 200),
      cc: addresses(item, 'CcRecipients'), bcc: addresses(item, 'BccRecipients'), replyTo: addresses(item, 'ReplyTo'),
      ...(html ? { html } : {}), ...(text ? { text } : {}),
      attachments,
      ...(messageId ? { messageId } : {}),
      references: item.value('References').match(/<[^<>\s]+>/g) ?? [],
      ...(automatic ? { automatic } : {}),
    };
  }

  async getAttachment(_folderId: string, _id: string, attachmentId: string): Promise<AttachmentData> {
    const [response] = await this.transport.call('GetAttachment', '<m:GetAttachment><m:AttachmentShape><t:IncludeMimeContent>true</t:IncludeMimeContent></m:AttachmentShape>'
      + `<m:AttachmentIds><t:AttachmentId Id="${esc(attachmentId)}"/></m:AttachmentIds></m:GetAttachment>`);
    const a = ok(response).at('Attachments')?.children[0];
    if (!a) throw new MailError('not_found', 'Attachment not found');
    const { filename, mime } = attachmentInfo(a, '');
    if (a.name !== 'ItemAttachment') return { filename, mime, base64: a.value('Content').replace(/\s+/g, '') };
    const base64 = a.find('MimeContent')?.text.replace(/\s+/g, '');
    if (!base64) throw new MailError('invalid', 'Exchange cannot export this attached item');
    return { filename, mime, base64 };
  }

  // ----- Changing -----
  /** Runs a batch operation to the end, then reports the first real failure. Items already gone only matter if all were. */
  private async batch(ids: string[], action: string, body: (ids: string[]) => string): Promise<void> {
    const errors: MailError[] = [];
    for (let i = 0; i < ids.length; i += BATCH) {
      const responses = await this.transport.call(action, body(ids.slice(i, i + BATCH)));
      errors.push(...responses.filter(failed).map(responseError));
    }
    const error = errors.find((e) => e.code !== 'not_found') ?? (errors.length === ids.length ? errors[0] : undefined);
    if (error) throw error;
  }

  async setFlags(_folderId: string, ids: string[], patch: FlagPatch): Promise<void> {
    const set = (path: string, value: string) => `<t:SetItemField>${path}<t:Message>${value}</t:Message></t:SetItemField>`;
    const setExtended = (tag: string, type: string, value: string) => {
      const path = extended(tag, type);
      return set(path, `<t:ExtendedProperty>${path}<t:Value>${value}</t:Value></t:ExtendedProperty>`);
    };
    let updates = '';
    if (patch.seen !== undefined) updates += set(field('message:IsRead'), `<t:IsRead>${patch.seen}</t:IsRead>`);
    if (patch.flagged !== undefined) {
      updates += set(field('item:Flag'), `<t:Flag><t:FlagStatus>${patch.flagged ? 'Flagged' : 'NotFlagged'}</t:FlagStatus></t:Flag>`);
    }
    if (patch.answered !== undefined) {
      // 102 = replied to sender; icon 261 = replied mail, -1 = default.
      updates += setExtended(PR_LAST_VERB, 'Integer', patch.answered ? '102' : '0');
      if (patch.answered) updates += setExtended(PR_LAST_VERB_TIME, 'SystemTime', new Date().toISOString());
      updates += setExtended(PR_ICON_INDEX, 'Integer', patch.answered ? '261' : '-1');
    }
    if (!updates) return;
    await this.batch(ids, 'UpdateItem', (part) => '<m:UpdateItem ConflictResolution="AlwaysOverwrite" MessageDisposition="SaveOnly"'
      + ' SendMeetingInvitationsOrCancellations="SendToNone" SuppressReadReceipts="true"><m:ItemChanges>'
      + part.map((id) => `<t:ItemChange><t:ItemId Id="${esc(id)}"/><t:Updates>${updates}</t:Updates></t:ItemChange>`).join('')
      + '</m:ItemChanges></m:UpdateItem>');
  }

  async move(_folderId: string, ids: string[], targetId: string): Promise<void> {
    await this.batch(ids, 'MoveItem', (part) => `<m:MoveItem><m:ToFolderId>${folderRef(targetId)}</m:ToFolderId>${itemIds(part)}</m:MoveItem>`);
  }

  async remove(folderId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    // SoftDelete leaves the user's view but stays in Recoverable Items.
    await this.deleteItems(ids, folderId === await this.folderId('trash') ? 'SoftDelete' : 'MoveToDeletedItems');
  }

  private deleteItems(ids: string[], type: 'SoftDelete' | 'MoveToDeletedItems'): Promise<void> {
    return this.batch(ids, 'DeleteItem', (part) => `<m:DeleteItem DeleteType="${type}" SendMeetingCancellations="SendToNone"`
      + ` AffectedTaskOccurrences="AllOccurrences" SuppressReadReceipts="true">${itemIds(part)}</m:DeleteItem>`);
  }

  // ----- Writing -----
  private async createItem(m: OutgoingMessage, disposition: 'SendAndSaveCopy' | 'SaveOnly', folder: 'sentitems' | 'drafts'): Promise<XmlNode> {
    // Bcc is passed as a property, so it is kept regardless of how the server treats a Bcc header in MIME.
    const mime = await buildMime(this.account, m, false);
    const [response] = await this.transport.call('CreateItem', `<m:CreateItem MessageDisposition="${disposition}">`
      + `<m:SavedItemFolderId>${distinguished(folder)}</m:SavedItemFolderId><m:Items><t:Message>`
      + `<t:MimeContent CharacterSet="UTF-8">${mime.toString('base64')}</t:MimeContent>`
      + (m.bcc.length ? `<t:BccRecipients>${mailboxes(m.bcc)}</t:BccRecipients>` : '')
      + (disposition === 'SaveOnly' ? '<t:IsRead>true</t:IsRead>' : '')
      + '</t:Message></m:Items></m:CreateItem>');
    return ok(response);
  }

  async send(m: OutgoingMessage): Promise<{ warning?: string }> {
    const response = await this.createItem(m, 'SendAndSaveCopy', 'sentitems');
    return response.attrs.ResponseClass === 'Warning' ? { warning: response.value('MessageText') || response.value('ResponseCode') } : {};
  }

  async saveDraft(m: OutgoingMessage, replaces?: MessageRef): Promise<MessageRef | null> {
    const response = await this.createItem(m, 'SaveOnly', 'drafts');
    const id = response.at('Items')?.children[0]?.at('ItemId')?.attrs.Id;
    // The new draft is stored, so failing to clean up the old one must not look like a failed save.
    if (replaces) await this.deleteItems([replaces.id], 'SoftDelete').catch(() => {});
    const folderId = id && await this.folderId('drafts').catch(() => undefined);
    return id && folderId ? { folderId, id } : null;
  }

  // ----- Watching -----
  watch(onNew: (n: NewMail) => void): void {
    clearTimeout(this.timer);
    /** Newest arrival time already reported; EWS times have one-second precision, so its items are remembered too. */
    let last: number | undefined;
    let atLast = new Set<string>();
    let delay = this.pollMs;

    const poll = async () => {
      const folderId = await this.folderId('inbox');
      if (!folderId) return;
      const { items } = await this.findItems(folderId, ['item:Subject', 'item:DateTimeReceived', 'message:From', 'message:IsRead'].map(field).join(''), 0, POLL_ITEMS);
      const rows = items.map((item) => ({ item, id: item.at('ItemId')?.attrs.Id ?? '', time: Date.parse(itemDate(item)) }));
      const since = last;
      const fresh = since === undefined ? [] : rows.filter((r) => (r.time > since || (r.time === since && !atLast.has(r.id))) && !isSeen(r.item));
      const newest = Math.max(since ?? 0, ...rows.map((r) => r.time));
      const current = rows.filter((r) => r.time === newest).map((r) => r.id);
      atLast = new Set(newest === since ? [...atLast, ...current] : current);
      last = newest;
      if (!fresh.length || this.closed) return;
      const { item } = fresh[0];
      const from = this.sender(item);
      try {
        onNew({ folderId, count: fresh.length, latest: { from: from.name || from.address, subject: item.value('Subject') } });
      } catch { /* a listener's failure must not stop polling */ }
    };
    const schedule = (ms: number) => {
      if (this.closed) return;
      const timer = setTimeout(async () => {
        try {
          await poll();
          delay = this.pollMs;
        } catch (e) {
          // Repeating a rejected login every minute could lock the domain account.
          delay = toMailError(e).code === 'auth' ? MAX_BACKOFF_MS : Math.min(delay * 2, MAX_BACKOFF_MS);
        }
        if (this.timer === timer) schedule(delay);
      }, ms);
      timer.unref();
      this.timer = timer;
    };
    schedule(0);
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.timer);
    this.transport.close();
  }
}
