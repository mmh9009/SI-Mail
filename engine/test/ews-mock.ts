/** In-process Exchange stand-in: real NTLM/Basic verification, schema-order checks and a small in-memory mailbox. */
import { createHash, createHmac, randomBytes, X509Certificate } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { XMLParser } from 'fast-xml-parser';

export const USER = 'User';
export const PASSWORD = 'Password';
export const DOMAIN = 'Domain';
/** Published MD4(UTF-16LE("Password")), so the server side does not depend on the code under test. */
const NT_HASH = Buffer.from('a4f49c406510bdcab6824ee7c30fd852', 'hex');

/** Self-signed test-only certificate for localhost, signed with ecdsa-with-SHA384. */
const TLS_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgZSx90grGODL/q3ww
FOtYiMwqvmfUa8x1jnx10ukM2b2hRANCAARP+fTTbsTXgZfxVeiDQK9bCT7Ahfas
qg8l3tyOcB6Xq8hwtqOd6ImXnn0fMI2EqdqEVx4kH5BxKT/+BXbYShgK
-----END PRIVATE KEY-----`;
export const TLS_CERT = `-----BEGIN CERTIFICATE-----
MIIBPjCB5aADAgECAgkA2r5x2j/x008wCgYIKoZIzj0EAwMwFDESMBAGA1UEAwwJ
bG9jYWxob3N0MCAXDTI2MTIyMjIwMzIyM1oYDzIxMjYxMTI4MjAzMjIzWjAUMRIw
EAYDVQQDDAlsb2NhbGhvc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAARP+fTT
bsTXgZfxVeiDQK9bCT7Ahfasqg8l3tyOcB6Xq8hwtqOd6ImXnn0fMI2EqdqEVx4k
H5BxKT/+BXbYShgKox4wHDAaBgNVHREEEzARgglsb2NhbGhvc3SHBH8AAAEwCgYI
KoZIzj0EAwMDSAAwRQIhAI56prygr+hNsVxKERdF/z2rS3+SWCYpl9/119323sY8
AiB48UAniFYzTDN6vUQQIK3wj8JTbv21FQtwjMBD12MbuA==
-----END CERTIFICATE-----`;

// ---------- Parsed request ----------
export interface El { name: string; attrs: Record<string, string>; kids: El[]; text: string }
const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false, trimValues: false });

function toEl(raw: Record<string, unknown>): El {
  const name = Object.keys(raw).find((k) => k !== ':@')!;
  const el: El = { name, attrs: (raw[':@'] ?? {}) as Record<string, string>, kids: [], text: '' };
  for (const child of raw[name] as Record<string, unknown>[]) {
    if ('#text' in child) el.text += String(child['#text']);
    else el.kids.push(toEl(child));
  }
  return el;
}
export const kid = (el: El | undefined, ...path: string[]) => path.reduce<El | undefined>((e, n) => e?.kids.find((k) => k.name === n), el);
export const descendants = (el: El, name: string): El[] => el.kids.flatMap((k) => [...(k.name === name ? [k] : []), ...descendants(k, name)]);

// ---------- Schema subset (messages.xsd / types.xsd sequences) ----------
interface Rule { seq?: string[]; required?: string[]; attrs?: Record<string, RegExp>; requiredAttrs?: string[] }
const ANY = /^[^]+$/;
const PATHS = ['t:FieldURI', 't:IndexedFieldURI', 't:ExtendedFieldURI'];
const ID = { attrs: { Id: ANY, ChangeKey: ANY }, requiredAttrs: ['Id'] };
const PAGE = { attrs: { MaxEntriesReturned: /^[1-9]\d*$/, Offset: /^\d+$/, BasePoint: /^(Beginning|End)$/ }, requiredAttrs: ['Offset', 'BasePoint'] };
const ITEM_SHAPE = ['t:BaseShape', 't:IncludeMimeContent', 't:BodyType', 't:UniqueBodyType', 't:NormalizedBodyType', 't:FilterHtmlContent', 't:ConvertHtmlCodePageToUTF8', 't:AdditionalProperties'];
const SCHEMA: Record<string, Rule> = {
  'm:GetFolder': { seq: ['m:FolderShape', 'm:FolderIds'], required: ['m:FolderShape', 'm:FolderIds'] },
  'm:FindFolder': { seq: ['m:FolderShape', 'm:IndexedPageFolderView', 'm:Restriction', 'm:ParentFolderIds'], required: ['m:FolderShape', 'm:ParentFolderIds'], attrs: { Traversal: /^(Shallow|Deep|SoftDeleted)$/ }, requiredAttrs: ['Traversal'] },
  'm:FindItem': {
    seq: ['m:ItemShape', 'm:IndexedPageItemView', 'm:GroupBy', 'm:Restriction', 'm:SortOrder', 'm:ParentFolderIds', 'm:QueryString'], required: ['m:ItemShape', 'm:ParentFolderIds'],
    attrs: { Traversal: /^(Shallow|SoftDeleted|Associated)$/ }, requiredAttrs: ['Traversal'],
  },
  'm:GetItem': { seq: ['m:ItemShape', 'm:ItemIds'], required: ['m:ItemShape', 'm:ItemIds'] },
  'm:GetAttachment': { seq: ['m:AttachmentShape', 'm:AttachmentIds'], required: ['m:AttachmentIds'] },
  'm:UpdateItem': {
    seq: ['m:SavedItemFolderId', 'm:ItemChanges'], required: ['m:ItemChanges'], requiredAttrs: ['ConflictResolution'],
    attrs: { ConflictResolution: /^(NeverOverwrite|AutoResolve|AlwaysOverwrite)$/, MessageDisposition: /^(SaveOnly|SendOnly|SendAndSaveCopy)$/, SendMeetingInvitationsOrCancellations: /^SendToNone$/, SuppressReadReceipts: /^(true|false)$/ },
  },
  'm:MoveItem': { seq: ['m:ToFolderId', 'm:ItemIds', 'm:ReturnNewItemIds'], required: ['m:ToFolderId', 'm:ItemIds'] },
  'm:DeleteItem': {
    seq: ['m:ItemIds'], required: ['m:ItemIds'], requiredAttrs: ['DeleteType'],
    attrs: { DeleteType: /^(HardDelete|SoftDelete|MoveToDeletedItems)$/, SendMeetingCancellations: /^SendToNone$/, AffectedTaskOccurrences: /^(AllOccurrences|SpecifiedOccurrenceOnly)$/, SuppressReadReceipts: /^(true|false)$/ },
  },
  'm:CreateItem': { seq: ['m:SavedItemFolderId', 'm:Items'], required: ['m:Items'], attrs: { MessageDisposition: /^(SaveOnly|SendOnly|SendAndSaveCopy)$/, SendMeetingInvitations: ANY } },
  'm:FolderShape': { seq: ['t:BaseShape', 't:AdditionalProperties'], required: ['t:BaseShape'] },
  'm:ItemShape': { seq: ITEM_SHAPE, required: ['t:BaseShape'] },
  'm:AttachmentShape': { seq: ['t:IncludeMimeContent', 't:BodyType', 't:FilterHtmlContent', 't:AdditionalProperties'] },
  'm:IndexedPageFolderView': PAGE, 'm:IndexedPageItemView': PAGE,
  'm:FolderIds': { seq: ['t:FolderId|t:DistinguishedFolderId'] }, 'm:ParentFolderIds': { seq: ['t:FolderId|t:DistinguishedFolderId'] },
  'm:ToFolderId': { seq: ['t:FolderId|t:DistinguishedFolderId'] }, 'm:SavedItemFolderId': { seq: ['t:FolderId|t:DistinguishedFolderId'] },
  'm:ItemIds': { seq: ['t:ItemId'], required: ['t:ItemId'] }, 'm:AttachmentIds': { seq: ['t:AttachmentId'], required: ['t:AttachmentId'] },
  'm:SortOrder': { seq: ['t:FieldOrder'], required: ['t:FieldOrder'] },
  't:FieldOrder': { seq: [PATHS.join('|')], attrs: { Order: /^(Ascending|Descending)$/ }, requiredAttrs: ['Order'] },
  'm:Restriction': { seq: ['t:And|t:Or|t:IsEqualTo'] }, 't:And': { seq: ['t:And|t:Or|t:IsEqualTo'] },
  't:IsEqualTo': { seq: [PATHS.join('|'), 't:FieldURIOrConstant'], required: ['t:FieldURIOrConstant'] },
  't:FieldURIOrConstant': { seq: ['t:FieldURI|t:Constant'] }, 't:Constant': { attrs: { Value: /^[^]*$/ }, requiredAttrs: ['Value'] },
  't:AdditionalProperties': { seq: [PATHS.join('|')] },
  't:FieldURI': { attrs: { FieldURI: /^(folder|item|message):\w+$/ }, requiredAttrs: ['FieldURI'] },
  't:ExtendedFieldURI': { attrs: { PropertyTag: /^0x[0-9A-Fa-f]{1,4}$/, PropertyType: /^(Integer|String|Boolean|SystemTime)$/ }, requiredAttrs: ['PropertyTag', 'PropertyType'] },
  't:FolderId': ID, 't:ItemId': ID, 't:AttachmentId': { attrs: { Id: ANY }, requiredAttrs: ['Id'] },
  't:DistinguishedFolderId': { attrs: { Id: /^(inbox|sentitems|drafts|deleteditems|junkemail|msgfolderroot|archive)$/ }, requiredAttrs: ['Id'] },
  'm:ItemChanges': { seq: ['t:ItemChange'], required: ['t:ItemChange'] }, 't:ItemChange': { seq: ['t:ItemId', 't:Updates'], required: ['t:ItemId', 't:Updates'] },
  't:Updates': { seq: ['t:AppendToItemField|t:SetItemField|t:DeleteItemField'] }, 't:SetItemField': { seq: [PATHS.join('|'), 't:Message'], required: ['t:Message'] },
  'm:Items': { seq: ['t:Message'], required: ['t:Message'] },
  't:Message': {
    seq: ['t:MimeContent', 't:ItemId', 't:ParentFolderId', 't:ItemClass', 't:Subject', 't:Body', 't:Attachments', 't:ExtendedProperty', 't:Flag',
      't:Sender', 't:ToRecipients', 't:CcRecipients', 't:BccRecipients', 't:From', 't:InternetMessageId', 't:IsRead', 't:References', 't:ReplyTo'],
  },
  't:MimeContent': { attrs: { CharacterSet: ANY } }, 't:Flag': { seq: ['t:FlagStatus', 't:StartDate', 't:DueDate', 't:CompleteDate'], required: ['t:FlagStatus'] },
  't:ExtendedProperty': { seq: ['t:ExtendedFieldURI', 't:Value|t:Values'], required: ['t:ExtendedFieldURI', 't:Value'] },
  't:BccRecipients': { seq: ['t:Mailbox'] }, 't:Mailbox': { seq: ['t:Name', 't:EmailAddress', 't:RoutingType', 't:MailboxType'] },
};
const LEAVES = new Set(['t:BaseShape', 't:BodyType', 't:IncludeMimeContent', 'm:QueryString', 't:IsRead', 't:FlagStatus', 't:Value', 't:Name', 't:EmailAddress']);

function schemaErrors(el: El): string[] {
  const rule = SCHEMA[el.name];
  if (!rule) return LEAVES.has(el.name) && !el.kids.length ? [] : [`unexpected element ${el.name}`];
  const errors: string[] = [];
  let at = 0;
  for (const k of el.kids) {
    const i = (rule.seq ?? []).findIndex((s) => s.split('|').includes(k.name));
    if (i < at) errors.push(`${k.name} is not allowed here in ${el.name}`);
    else at = i;
  }
  for (const r of rule.required ?? []) if (!kid(el, r)) errors.push(`${el.name} lacks ${r}`);
  for (const r of rule.requiredAttrs ?? []) if (!(r in el.attrs)) errors.push(`${el.name} lacks @${r}`);
  for (const [k, v] of Object.entries(el.attrs)) if (!rule.attrs?.[k]?.test(v)) errors.push(`${el.name}@${k}="${v}" is invalid`);
  return [...errors, ...el.kids.flatMap(schemaErrors)];
}

// ---------- Mailbox ----------
export interface MockFolder { id: string; parent: string; name: string; cls?: string; element?: string; distinguished?: string; hidden?: boolean }
export interface MockAttachment { id: string; name: string; mime?: string; base64: string; contentId?: string; isInline?: boolean; item?: boolean }
export interface MockItem {
  id: string; folder: string; element?: string; subject: string; received: string; read?: boolean; flagged?: boolean; verb?: number;
  from?: { name: string; address: string }; smtp?: string; to?: { name: string; address: string }[]; cc?: { name: string; address: string }[]; headers?: Record<string, string>; html?: string; text?: string; messageId?: string; references?: string;
  attachments?: MockAttachment[]; mime?: string; bcc?: string[]; draft?: boolean;
}
export interface MockOptions { auth?: 'ntlm' | 'basic' | 'negotiate'; tls?: boolean; folderPage?: number }

const x = (s: string) => s.replace(/[&<>"\r]/g, (c) => `&#${c.charCodeAt(0)};`);
const tag = (name: string, value: string | number | boolean | undefined) => (value === undefined ? '' : `<t:${name}>${x(String(value))}</t:${name}>`);
const mailbox = (a: { name: string; address?: string }) => `<t:Mailbox>${tag('Name', a.name)}${tag('EmailAddress', a.address)}</t:Mailbox>`;
const property = (t: string, type: string, v: string | number | boolean) => `<t:ExtendedProperty><t:ExtendedFieldURI PropertyTag="${t.toLowerCase()}" PropertyType="${type}"/>${tag('Value', v)}</t:ExtendedProperty>`;

export class EwsMock {
  options: MockOptions;
  url = '';
  folders: MockFolder[] = [
    { id: 'cal', parent: 'root', name: 'Calendar', cls: 'IPF.Appointment', element: 'CalendarFolder' },
    { id: 'zeta', parent: 'root', name: 'Zeta', cls: 'IPF.Note' },
    { id: 'trash', parent: 'root', name: 'Deleted Items', cls: 'IPF.Note', distinguished: 'deleteditems' },
    { id: 'calmail', parent: 'cal', name: 'Under calendar', cls: 'IPF.Note' },
    { id: 'inbox', parent: 'root', name: 'Inbox', cls: 'IPF.Note', distinguished: 'inbox' },
    { id: 'in2', parent: 'in1', name: 'Deep & <nested>', cls: 'IPF.Note' },
    { id: 'in1', parent: 'inbox', name: 'Projects' },
    { id: 'sent', parent: 'root', name: 'Sent Items', cls: 'IPF.Note', distinguished: 'sentitems' },
    { id: 'drafts', parent: 'root', name: 'Drafts', cls: 'IPF.Note', distinguished: 'drafts' },
    { id: 'secret', parent: 'root', name: 'Hidden', cls: 'IPF.Note', hidden: true },
    { id: 'arc', parent: 'root', name: 'Archive', cls: 'IPF.Note' },
    { id: 'alpha', parent: 'root', name: 'Alpha', cls: 'IPF.Note' },
  ];
  items: MockItem[] = [];
  /** Every authenticated operation, in order. */
  requests: { action: string; el: El; socket: Socket }[] = [];
  schemaErrors: string[] = [];
  authFailures: string[] = [];
  handshakes = 0;
  /** Replies "server busy" to this many operations. */
  busy = 0;
  private server!: http.Server | https.Server;
  private sockets = new Set<Socket>();
  private states = new WeakMap<Socket, { type1?: Buffer; type2?: Buffer; challenge?: Buffer; ok?: boolean }>();
  private nextId = 1;

  constructor(options: MockOptions = {}) { this.options = options; }

  async start(): Promise<this> {
    const handler: http.RequestListener = (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => this.handle(req, res, Buffer.concat(chunks)));
    };
    this.server = this.options.tls ? https.createServer({ key: TLS_KEY, cert: TLS_CERT }, handler) : http.createServer(handler);
    this.server.on(this.options.tls ? 'secureConnection' : 'connection', (s: Socket) => { this.sockets.add(s); s.on('close', () => this.sockets.delete(s)); s.on('error', () => {}); });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.url = `${this.options.tls ? 'https' : 'http'}://127.0.0.1:${(this.server.address() as AddressInfo).port}/`;
    return this;
  }
  async stop(): Promise<void> {
    this.dropConnections();
    await new Promise((r) => this.server.close(r));
  }
  dropConnections(): void { for (const s of this.sockets) s.destroy(); }
  /** Makes live connections unauthenticated, as an IIS recycle does. */
  forgetLogins(): void { for (const s of this.sockets) this.states.delete(s); }
  last(action: string): El { return this.requests.findLast((r) => r.action === action)!.el; }

  // ----- HTTP and authentication -----
  private handle(req: http.IncomingMessage, res: http.ServerResponse, body: Buffer): void {
    const reply = (status: number, text = '', headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Length': Buffer.byteLength(text), 'Content-Type': 'text/xml; charset=utf-8', ...headers });
      res.end(text);
    };
    const challenge = this.authenticate(req, body);
    if (challenge) return reply(401, 'Unauthorized', { 'WWW-Authenticate': challenge });
    if (req.url !== '/EWS/Exchange.asmx') return reply(404, 'not here');
    try {
      const { status, xml } = this.operation(req, body.toString('utf8'));
      reply(status, `<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${xml}</s:Body></s:Envelope>`);
    } catch (e) {
      this.schemaErrors.push(String(e));
      reply(500, 'mock failure');
    }
  }

  /** Returns the WWW-Authenticate value to answer with, or undefined when the request may proceed. */
  private authenticate(req: http.IncomingMessage, body: Buffer): string | undefined {
    const header = req.headers.authorization ?? '';
    if (this.options.auth === 'basic') {
      const expected = [`${DOMAIN}\\${USER}`, USER].map((u) => `Basic ${Buffer.from(`${u}:${PASSWORD}`).toString('base64')}`);
      return expected.includes(header) ? undefined : 'Basic realm="ews"';
    }
    const scheme = this.options.auth === 'negotiate' ? 'Negotiate' : 'NTLM';
    const state = this.states.get(req.socket) ?? {};
    this.states.set(req.socket, state);
    const token = Buffer.from(header.startsWith(`${scheme} `) ? header.slice(scheme.length + 1) : '', 'base64');
    if (!token.length) return state.ok ? undefined : scheme;
    if (token.readUInt32LE(8) === 1) {
      if (body.length) this.authFailures.push('type1 carried a body');
      this.handshakes++;
      state.ok = false;
      state.type1 = token;
      state.challenge = randomBytes(8);
      state.type2 = this.type2(state.challenge);
      return `${scheme} ${state.type2.toString('base64')}`;
    }
    const problem = state.type2 ? this.verifyType3(token, state as { type1: Buffer; type2: Buffer; challenge: Buffer }) : 'type3 on a different connection';
    if (problem) { this.authFailures.push(problem); return scheme; }
    state.ok = true;
    return undefined;
  }

  private type2(challenge: Buffer): Buffer {
    const av = (id: number, v: Buffer) => { const h = Buffer.alloc(4); h.writeUInt16LE(id); h.writeUInt16LE(v.length, 2); return Buffer.concat([h, v]); };
    const time = Buffer.alloc(8);
    time.writeBigUInt64LE((BigInt(Date.now()) + 11_644_473_600_000n) * 10_000n);
    const info = Buffer.concat([av(2, Buffer.from(DOMAIN, 'utf16le')), av(1, Buffer.from('SERVER', 'utf16le')), av(7, time), av(0, Buffer.alloc(0))]);
    const b = Buffer.alloc(56);
    b.write('NTLMSSP\0', 'latin1');
    b.writeUInt32LE(2, 8);
    b.writeUInt32LE(56, 16);
    b.writeUInt32LE(0xe2898215, 20);
    challenge.copy(b, 24);
    b.writeUInt16LE(info.length, 40);
    b.writeUInt16LE(info.length, 42);
    b.writeUInt32LE(56, 44);
    return Buffer.concat([b, info]);
  }

  private verifyType3(m: Buffer, s: { type1: Buffer; type2: Buffer; challenge: Buffer }): string | undefined {
    const part = (at: number) => m.subarray(m.readUInt32LE(at + 4), m.readUInt32LE(at + 4) + m.readUInt16LE(at));
    const hmac = (key: Buffer, ...data: Buffer[]) => createHmac('md5', key).update(Buffer.concat(data)).digest();
    if (m.readUInt32LE(8) !== 3) return 'not a type3 message';
    const user = part(36).toString('utf16le');
    if (user.toUpperCase() !== USER.toUpperCase()) return `unknown user ${user}`;
    const key = hmac(NT_HASH, Buffer.from(user.toUpperCase() + part(28).toString('utf16le'), 'utf16le'));
    const nt = part(20);
    const proof = hmac(key, s.challenge, nt.subarray(16));
    if (!proof.equals(nt.subarray(0, 16))) return 'wrong NT proof';
    if (!part(12).equals(Buffer.alloc(24))) return 'LMv2 must be zero with a timestamp';
    const unsigned = Buffer.from(m);
    unsigned.fill(0, 72, 88);
    if (!hmac(hmac(key, proof), s.type1, s.type2, unsigned).equals(m.subarray(72, 88))) return 'wrong MIC';
    const av = new Map<number, Buffer>();
    for (let at = 16 + 28; nt.readUInt16LE(at) !== 0; at += 4 + nt.readUInt16LE(at + 2)) av.set(nt.readUInt16LE(at), nt.subarray(at + 4, at + 4 + nt.readUInt16LE(at + 2)));
    if (!((av.get(6)?.readUInt32LE() ?? 0) & 2)) return 'MIC flag missing';
    if (av.get(9)?.toString('utf16le') !== 'HTTP/127.0.0.1') return 'wrong target name';
    let binding: Buffer = Buffer.alloc(16);
    if (this.options.tls) {
      const data = Buffer.concat([Buffer.from('tls-server-end-point:'), createHash('sha384').update(new X509Certificate(TLS_CERT).raw).digest()]);
      const head = Buffer.alloc(20);
      head.writeUInt32LE(data.length, 16);
      binding = createHash('md5').update(Buffer.concat([head, data])).digest();
    }
    return av.get(10)?.equals(binding) ? undefined : 'wrong channel binding';
  }

  // ----- Operations -----
  private operation(req: http.IncomingMessage, text: string): { status: number; xml: string } {
    const envelope = (parser.parse(text) as Record<string, unknown>[]).map(toEl).find((e) => e.name === 'soap:Envelope');
    const el = kid(envelope, 'soap:Body')!.kids[0];
    const action = el.name.slice(2);
    this.requests.push({ action, el, socket: req.socket });
    const problems = schemaErrors(el);
    if (kid(envelope, 'soap:Header', 't:RequestServerVersion')?.attrs.Version !== 'Exchange2013_SP1') problems.push('bad server version');
    if (req.headers.soapaction !== `"http://schemas.microsoft.com/exchange/services/2006/messages/${action}"`) problems.push('bad SOAPAction');
    this.schemaErrors.push(...problems);
    if (problems.length) return { status: 500, xml: this.fault('ErrorSchemaValidation', problems.join('; ')) };
    if (this.busy > 0) { this.busy--; return { status: 500, xml: this.fault('ErrorServerBusy', 'Busy', '<t:Value Name="BackOffMilliseconds">20</t:Value>') }; }
    if (descendants(el, 't:DistinguishedFolderId').some((d) => d.attrs.Id === 'archive')) return { status: 500, xml: this.fault('ErrorSchemaValidation', "The 'Id' attribute is invalid") };

    const messages = (this[`on${action}` as 'onGetItem'](el)).map((r) => (typeof r === 'string'
      ? `<m:${action}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${r}</m:${action}ResponseMessage>`
      : `<m:${action}ResponseMessage ResponseClass="Error"><m:MessageText>${r.error} happened</m:MessageText><m:ResponseCode>${r.error}</m:ResponseCode></m:${action}ResponseMessage>`));
    return {
      status: 200,
      xml: `<m:${action}Response xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"><m:ResponseMessages>${messages.join('')}</m:ResponseMessages></m:${action}Response>`,
    };
  }
  private fault(code: string, message: string, extra = ''): string {
    return `<s:Fault><faultcode xmlns:a="http://schemas.microsoft.com/exchange/services/2006/types">a:${code}</faultcode><faultstring xml:lang="en-US">${x(message)}</faultstring><detail>`
      + `<e:ResponseCode xmlns:e="http://schemas.microsoft.com/exchange/services/2006/errors">${code}</e:ResponseCode><t:MessageXml xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">${extra}</t:MessageXml></detail></s:Fault>`;
  }

  private folder(ref: El): MockFolder | undefined {
    return this.folders.find((f) => (ref.name === 't:FolderId' ? f.id : f.distinguished) === ref.attrs.Id);
  }
  onGetFolder(el: El) {
    return kid(el, 'm:FolderIds')!.kids.map((ref) => {
      const f = this.folder(ref);
      return f ? `<m:Folders><t:Folder><t:FolderId Id="${f.id}" ChangeKey="k"/></t:Folder></m:Folders>` : { error: 'ErrorFolderNotFound' };
    });
  }
  onFindFolder(el: El) {
    const view = kid(el, 'm:IndexedPageFolderView')!.attrs;
    const offset = Number(view.Offset);
    const end = offset + Math.min(Number(view.MaxEntriesReturned), this.options.folderPage ?? Infinity);
    const xml = this.folders.slice(offset, end).map((f) => {
      const inside = this.items.filter((i) => i.folder === f.id);
      const name = f.element ?? 'Folder';
      return `<t:${name}><t:FolderId Id="${f.id}" ChangeKey="k"/><t:ParentFolderId Id="${f.parent}" ChangeKey="k"/>${tag('FolderClass', f.cls)}${tag('DisplayName', f.name)}${tag('TotalCount', inside.length)}`
        + `${f.hidden ? property('0x10F4', 'Boolean', true) : ''}${tag('UnreadCount', inside.filter((i) => !i.read).length)}</t:${name}>`;
    }).join('');
    return [`<m:RootFolder IndexedPagingOffset="${Math.min(end, this.folders.length)}" TotalItemsInView="${this.folders.length}" IncludesLastItemInRange="${end >= this.folders.length}"><t:Folders>${xml}</t:Folders></m:RootFolder>`];
  }
  onFindItem(el: El) {
    const folder = this.folder(kid(el, 'm:ParentFolderIds')!.kids[0]);
    if (!folder) return [{ error: 'ErrorFolderNotFound' }];
    let list = this.items.filter((i) => i.folder === folder.id).sort((a, b) => b.received.localeCompare(a.received));
    for (const test of descendants(el, 't:IsEqualTo')) {
      const value = kid(test, 't:FieldURIOrConstant', 't:Constant')!.attrs.Value;
      if (kid(test, 't:FieldURI')?.attrs.FieldURI === 'message:IsRead') list = list.filter((i) => String(!!i.read) === value);
      if (kid(test, 't:ExtendedFieldURI')?.attrs.PropertyTag === '0x1090') list = list.filter((i) => (i.flagged ? '2' : '0') === value);
    }
    for (const term of kid(el, 'm:QueryString')?.text.split(' ') ?? []) {
      if (term === 'isread:false') list = list.filter((i) => !i.read);
      else if (term === 'isflagged:true') list = list.filter((i) => i.flagged);
      else list = list.filter((i) => `${i.subject} ${i.text}`.toLowerCase().includes(term.replaceAll('"', '').toLowerCase()));
    }
    const view = kid(el, 'm:IndexedPageItemView')!.attrs;
    const offset = Number(view.Offset);
    const end = offset + Number(view.MaxEntriesReturned);
    const xml = list.slice(offset, end).map((i) => this.itemXml(i, false)).join('');
    return [`<m:RootFolder IndexedPagingOffset="${Math.min(end, list.length)}" TotalItemsInView="${list.length}" IncludesLastItemInRange="${end >= list.length}"><t:Items>${xml}</t:Items></m:RootFolder>`];
  }
  private itemXml(i: MockItem, full: boolean, preview = !full): string {
    const name = i.element ?? 'Message';
    const attachments = (i.attachments ?? []).map((a) => this.attachmentXml(a, false)).join('');
    return `<t:${name}><t:ItemId Id="${x(i.id)}" ChangeKey="ck"/><t:ParentFolderId Id="${x(i.folder)}"/>${tag('Subject', i.subject)}`
      + (full ? `<t:Body BodyType="HTML">${x(i.html ?? '')}</t:Body>${attachments ? `<t:Attachments>${attachments}</t:Attachments>` : ''}` : '')
      + `${tag('DateTimeReceived', i.received)}${tag('IsDraft', !!i.draft)}${tag('DisplayTo', (i.to ?? []).map((a) => a.name).join('; '))}${tag('HasAttachments', !!i.attachments?.length)}`
      + `${i.verb ? property('0x1081', 'Integer', i.verb) : ''}${i.smtp ? property('0x5D02', 'String', i.smtp) : ''}<t:Flag>${tag('FlagStatus', i.flagged ? 'Flagged' : 'NotFlagged')}</t:Flag>`
      + (full ? tag('TextBody', i.text) : '') + (preview ? tag('Preview', i.text) : '')
      + (full && i.to ? `<t:ToRecipients>${i.to.map(mailbox).join('')}</t:ToRecipients>` : '')
      + (full && i.cc ? `<t:CcRecipients>${i.cc.map(mailbox).join('')}</t:CcRecipients>` : '')
      + (full && i.headers ? `<t:InternetMessageHeaders>${Object.entries(i.headers).map(([k, v]) => `<t:InternetMessageHeader HeaderName="${x(k)}">${x(v)}</t:InternetMessageHeader>`).join('')}</t:InternetMessageHeaders>` : '')
      + (full && i.bcc?.length ? `<t:BccRecipients>${i.bcc.map((b) => mailbox({ name: '', address: b })).join('')}</t:BccRecipients>` : '')
      + (i.from ? `<t:From>${mailbox(full ? i.from : { name: i.from.name })}</t:From>` : '')
      + `${tag('InternetMessageId', i.messageId)}${i.element ? '' : tag('IsRead', !!i.read)}${full ? tag('References', i.references) : ''}</t:${name}>`;
  }
  private attachmentXml(a: MockAttachment, content: boolean): string {
    const name = a.item ? 'ItemAttachment' : 'FileAttachment';
    return `<t:${name}><t:AttachmentId Id="${a.id}"/>${tag('Name', a.name)}${tag('ContentType', a.mime)}${tag('ContentId', a.contentId)}${tag('Size', Buffer.from(a.base64, 'base64').length)}${tag('IsInline', !!a.isInline)}`
      + `${content ? (a.item ? `<t:Message><t:MimeContent CharacterSet="UTF-8">${a.base64}</t:MimeContent></t:Message>` : `<t:Content>${a.base64}</t:Content>`) : ''}</t:${name}>`;
  }
  /** Applies `fn` to every referenced item, answering ErrorItemNotFound for unknown ones. */
  private each(refs: El[], fn: (i: MockItem, ref: El) => string) {
    return refs.map((ref) => {
      const item = this.items.find((i) => i.id === (ref.name === 't:ItemId' ? ref : kid(ref, 't:ItemId')!).attrs.Id);
      return item ? fn(item, ref) : { error: 'ErrorItemNotFound' };
    });
  }
  onGetItem(el: El) {
    const preview = descendants(el, 't:FieldURI').some((f) => f.attrs.FieldURI === 'item:Preview');
    return this.each(kid(el, 'm:ItemIds')!.kids, (i) => `<m:Items>${this.itemXml(i, true, preview)}</m:Items>`);
  }
  onGetAttachment(el: El) {
    return kid(el, 'm:AttachmentIds')!.kids.map((ref) => {
      const a = this.items.flatMap((i) => i.attachments ?? []).find((z) => z.id === ref.attrs.Id);
      return a ? `<m:Attachments>${this.attachmentXml(a, true)}</m:Attachments>` : { error: 'ErrorAttachmentNotFound' };
    });
  }
  onUpdateItem(el: El) {
    return this.each(kid(el, 'm:ItemChanges')!.kids, (i, change) => {
      for (const set of kid(change, 't:Updates')!.kids) {
        const message = kid(set, 't:Message')!;
        const uri = kid(set, 't:FieldURI')?.attrs.FieldURI;
        if (uri === 'message:IsRead') i.read = kid(message, 't:IsRead')!.text === 'true';
        if (uri === 'item:Flag') i.flagged = kid(message, 't:Flag', 't:FlagStatus')!.text === 'Flagged';
        if (kid(set, 't:ExtendedFieldURI')?.attrs.PropertyTag === '0x1081') i.verb = Number(kid(message, 't:ExtendedProperty', 't:Value')!.text);
      }
      return `<m:Items><t:Message><t:ItemId Id="${x(i.id)}" ChangeKey="ck2"/></t:Message></m:Items>`;
    });
  }
  onMoveItem(el: El) {
    const target = this.folder(kid(el, 'm:ToFolderId')!.kids[0])!;
    return this.each(kid(el, 'm:ItemIds')!.kids, (i) => { i.folder = target.id; return ''; });
  }
  onDeleteItem(el: El) {
    return this.each(kid(el, 'm:ItemIds')!.kids, (i) => {
      if (el.attrs.DeleteType === 'MoveToDeletedItems') i.folder = 'trash';
      else this.items.splice(this.items.indexOf(i), 1);
      return '';
    });
  }
  onCreateItem(el: El) {
    const message = kid(el, 'm:Items', 't:Message')!;
    const sent = el.attrs.MessageDisposition !== 'SaveOnly';
    const mime = Buffer.from(kid(message, 't:MimeContent')!.text, 'base64').toString('utf8');
    const id = `new${this.nextId++}`;
    this.items.push({
      id, folder: this.folder(kid(el, 'm:SavedItemFolderId')!.kids[0])!.id, subject: /^Subject: (.*)$/m.exec(mime)?.[1].trim() ?? '', received: new Date().toISOString(),
      read: true, mime, draft: !sent, bcc: descendants(message, 't:EmailAddress').map((e) => e.text),
    });
    return [sent ? '<m:Items/>' : `<m:Items><t:Message><t:ItemId Id="${id}" ChangeKey="ck"/></t:Message></m:Items>`];
  }
}
