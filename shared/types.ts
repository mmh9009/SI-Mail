/** Contract shared by the extension UI and the local engine. Pure types + constants only. */

export const HOST_NAME = 'com.si.mail';

// ---------- Accounts ----------
export type Security = 'tls' | 'starttls' | 'none';
export interface ServerEndpoint { host: string; port: number; security: Security }

/** Accounts that sign in on the provider's own page instead of with a password */
export type OAuthId = 'google' | 'microsoft';

export interface AccountConfig {
  id: string;
  type: 'imap' | 'ews';
  /** Sender display name */
  name: string;
  email: string;
  username: string;
  imap?: ServerEndpoint;
  smtp?: ServerEndpoint;
  ews?: { url: string; auth: 'ntlm' | 'basic'; domain?: string };
  oauth?: OAuthId;
  /** Accept self-signed certificates (common on internal Exchange servers). Off by default. */
  allowInvalidCert?: boolean;
  signature?: string;
  /** Other addresses that deliver to this mailbox */
  aliases?: string[];
}

// ---------- Mail ----------
export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive';
export interface Folder {
  id: string;
  name: string;
  /** Nesting depth, 0 = top level. Folders are returned in tree (pre-)order. */
  depth: number;
  role?: FolderRole;
  unread: number;
  total: number;
}
export interface Address { name: string; address: string }
export interface MessageSummary {
  id: string;
  folderId: string;
  /** RFC Message-ID, when the server gives it */
  messageId?: string;
  subject: string;
  from: Address;
  to: Address[];
  cc?: Address[];
  /** ISO 8601 */
  date: string;
  preview: string;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  hasAttachments: boolean;
}
export interface AttachmentInfo {
  id: string;
  filename: string;
  mime: string;
  size: number;
  /** Set for inline images referenced as cid: from the HTML (without angle brackets) */
  contentId?: string;
  inline: boolean;
}
export interface MessageFull extends MessageSummary {
  cc: Address[];
  bcc: Address[];
  replyTo: Address[];
  html?: string;
  text?: string;
  attachments: AttachmentInfo[];
  /** RFC Message-ID including angle brackets */
  messageId?: string;
  references: string[];
  /** Written by a program: SI-Mail itself, or a mailing list, notifier or auto-responder */
  automatic?: 'si-mail' | 'other';
}
export interface AttachmentData { filename: string; mime: string; base64: string }

export interface ListQuery {
  folderId: string;
  /** Opaque value from the previous page's nextCursor */
  cursor?: string;
  /** Rows that left this listing since the cursor was issued; servers that page by offset step back by it */
  removed?: number;
  limit: number;
  /** Free text search over subject, sender and body */
  search?: string;
  unreadOnly?: boolean;
  flaggedOnly?: boolean;
  /** Include matching pinned messages outside the first page. */
  includePinned?: boolean;
}
export interface MessagePage {
  items: MessageSummary[];
  nextCursor?: string;
  /** What is remembered about these messages, by message id */
  records?: Record<string, MailRecord>;
  pinned?: MessageSummary[];
}
export interface FlagPatch { seen?: boolean; flagged?: boolean; answered?: boolean }

export interface OutgoingMessage {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  html: string;
  text: string;
  attachments: (AttachmentData & { contentId?: string })[];
  inReplyTo?: string;
  references?: string[];
  /** Set by the engine so the sent message and its Sent copy share one Message-ID */
  messageId?: string;
  /** Set by the engine on mail nobody pressed Send for, so other programs do not answer it */
  auto?: 'reply' | 'forward';
}
/** The message being answered/forwarded, so the engine can mark it as answered. */
export interface MessageRef { folderId: string; id: string }

// ---------- AI ----------
export type AiProviderId = 'anthropic' | 'openai' | 'gemini' | 'deepseek';
export interface AiProviderConfig {
  baseUrl?: string;
  /** Cheap/quick model: summaries, translation, triage */
  fastModel: string;
  /** Better model: writing replies */
  smartModel: string;
}
export interface AiSettings { active: AiProviderId; providers: Record<AiProviderId, AiProviderConfig> }
export type AiSettingsView = AiSettings & { hasKey: Record<AiProviderId, boolean> };

export type Tone = 'neutral' | 'warm' | 'formal' | 'firm' | 'apology';
export type AiLang = 'auto' | 'ar' | 'en';
export type AiTask =
  | { kind: 'summarize'; email: string; lang: AiLang }
  | { kind: 'translate'; email: string; lang: AiLang }
  | { kind: 'actions'; email: string; lang: AiLang }
  | { kind: 'ask'; email: string; question: string; history: { q: string; a: string }[] }
  | { kind: 'reply'; email: string; notes: string; lang: AiLang; tone: Tone; signName: string; previous?: string; change?: string }
  | { kind: 'compose'; notes: string; lang: AiLang; tone: Tone; signName: string; previous?: string; change?: string }
  | { kind: 'rewrite'; text: string; instruction: string };

export type TriagePriority = 'urgent' | 'action' | 'info' | 'low';
export interface TriageResult { id: string; priority: TriagePriority; reason: string }

// ---------- Decision models ----------
/** 'jev' = TypeSafe Jev, called directly */
export type DecideProviderId = 'jev' | 'openai';
export type Topic = 'finance' | 'claims' | 'patients' | 'meeting' | 'hr' | 'it' | 'legal' | 'sales' | 'marketing' | 'notice' | 'other';
export type NextStep = 'reply' | 'approve' | 'task' | 'schedule' | 'read' | 'archive' | 'junk';
/** A label the user defined; the model decides which messages it fits. */
export interface MailLabel { name: string; when: string; /** #rrggbb */ color?: string }
/** One "if this arrives, answer that" of the owner. */
export interface ReplyRule {
  id: string;
  on: boolean;
  /** The situation, in the owner's words */
  when: string;
  /** What to answer: notes for the writing model, or the exact text */
  reply: string;
  /** The writing model words the answer; otherwise it goes out as written */
  rewrite: boolean;
  /** Send at once; otherwise keep it in Drafts */
  send: boolean;
}
export interface Automation {
  /** Set by the engine whenever the automation changes: older mail is left alone */
  since?: string;
  forwardSpam: boolean;
  forwardTo: string;
  reply: boolean;
  rules: ReplyRule[];
}
export interface DecideSettings {
  active: DecideProviderId | 'off';
  /** Classify a message as soon as it is opened */
  auto: boolean;
  models: Record<DecideProviderId, string>;
  labels: MailLabel[];
  automation: Automation;
}
export type DecideView = DecideSettings & { hasKey: Record<DecideProviderId, boolean> };
export type SpamSign = 'credentials' | 'payment' | 'impersonation' | 'prize' | 'link' | 'advertising' | 'personal' | 'service';
export interface Decision {
  /** Undefined when the model was not sure enough */
  priority?: TriagePriority;
  topic?: Topic;
  next?: NextStep;
  needsReply: boolean;
  deadline: boolean;
  phishing: boolean;
  sensitive: boolean;
  /** Undefined on verdicts from before this was asked */
  spam?: boolean;
  why?: SpamSign;
  labels: string[];
  /** Labels the owner had when this was judged; a newer one is worth asking about */
  asked?: string[];
  /** Id of the reply rule the message clearly fits */
  rule?: string;
}
/** What the automation did with a message. Its presence means the message is dealt with. */
export interface AutoAction {
  at: string;
  did: 'replied' | 'drafted' | 'forwarded' | 'skipped' | 'failed';
  to?: string;
  rule?: string;
  /** The rule's situation as it was then */
  when?: string;
  /** Why it was skipped */
  why?: 'automatic' | 'own' | 'notTo' | 'answered' | 'recent';
  error?: string;
}

// ---------- Organiser ----------
export type TicketStatus = 'todo' | 'doing' | 'waiting' | 'done';
export interface MailRecord {
  key: string;
  accountId: string;
  /** Last place the message was seen; it may have moved since */
  folderId: string;
  id: string;
  messageId?: string;
  subject: string;
  from: Address;
  date: string;
  preview: string;
  answered?: boolean;
  /** ISO 8601, set when the message was pinned. */
  pinnedAt?: string;
  /** The model's verdict, kept so it is paid for once */
  decision?: Decision;
  auto?: AutoAction;
  status?: TicketStatus;
  /** Set by the owner; wins over the model's */
  priority?: TriagePriority;
  tags: string[];
  /** Who the owner is following this up with */
  who: string;
  note: string;
}
/** Omitted = unchanged, null or '' = cleared */
export type RecordPatch = { [K in 'decision' | 'auto' | 'status' | 'priority' | 'tags' | 'who' | 'note' | 'pinnedAt']?: MailRecord[K] | null };
export interface SmartQuery {
  /** Every group must match; any word inside a group will do */
  groups: string[][];
  from?: string;
  tag?: string;
  topic?: Topic;
  priority?: TriagePriority;
  status?: TicketStatus;
  /** YYYY-MM-DD */
  after?: string;
  before?: string;
}

// ---------- List colours ----------
export type ColorKind = 'fraud' | 'only' | 'to' | 'cc' | 'none' | 'urgent' | 'late' | 'deadline' | 'external' | 'files' | 'auto' | 'from' | 'subject' | 'label';
export interface ColorRule {
  id: string;
  kind: ColorKind;
  /** #rrggbb */
  color: string;
  on: boolean;
  /** For 'from' and 'subject': words, separated by commas; for 'label': its name */
  value?: string;
}

// ---------- Calendar ----------
export interface CalendarEvent {
  /** '' = new */
  id: string;
  title: string;
  /** ISO 8601; local midnight for all-day events */
  start: string;
  end: string;
  allDay?: boolean;
  repeat?: 'day' | 'week' | 'month' | 'year';
  place: string;
  note: string;
  /** Minutes before the start; negative = after it (09:00 of an all-day event); null = no reminder */
  remind: number | null;
  /** The message it came from */
  mail?: { accountId: string; folderId: string; id: string; messageId?: string; subject: string };
  /** Set by the engine */
  saved: string;
  /** Start of the last occurrence that was announced */
  reminded?: string;
}
/** An appointment the model found in a message, in local time. */
export interface EventDraft { title: string; day: string; time?: string; endTime?: string; place: string }

// ---------- Updates ----------
export interface UpdateStatus {
  /** false = no update address was built into this copy */
  configured: boolean;
  current: string;
  latest?: string;
  available: boolean;
  mandatory: boolean;
  canInstall: boolean;
  /** Where to get the update by hand */
  page?: string;
  notes: { ar: string[]; en: string[] };
}

// ---------- RPC ----------
export interface Rpc {
  'engine.info': [undefined, { version: string; platform: string; oauth: Record<OAuthId, boolean>; /** Folder the browser must load for updates to take effect */ extensionDir?: string; extensionVersion?: string }];
  'accounts.list': [undefined, AccountConfig[]];
  /** password omitted = keep the stored one */
  'accounts.test': [{ account: AccountConfig; password?: string }, { folders: number }];
  'accounts.save': [{ account: AccountConfig; password?: string }, AccountConfig];
  'accounts.remove': [{ id: string }, null];
  /** Returns the provider page to open; 'oauth.finish' resolves once the user has signed in there */
  'oauth.begin': [{ provider: OAuthId; email?: string }, { flowId: string; url: string }];
  'oauth.finish': [{ flowId: string; name: string; signature?: string }, { account: AccountConfig; warning?: string }];
  'oauth.cancel': [{ flowId: string }, null];
  'mail.folders': [{ accountId: string }, Folder[]];
  'mail.list': [{ accountId: string; query: ListQuery }, MessagePage];
  /** The other messages of the same conversation, oldest first */
  'mail.thread': [{ accountId: string; folderId: string; id: string }, MessageSummary[]];
  /** Server search over every folder except drafts, trash and junk */
  'mail.searchAll': [{ accountId: string; query: SmartQuery }, MessagePage];
  'records.list': [{ accountId: string }, { records: MailRecord[]; auto: boolean }];
  'records.update': [{ accountId: string; message: MessageSummary; patch: RecordPatch }, MailRecord];
  /** Classify new mail as it arrives */
  'records.auto': [{ on: boolean }, null];
  /** Classifies the messages of one page that were never classified, or not since a label was added; call again with the cursor for older ones */
  'records.classify': [{ accountId: string; folderId: string; cursor?: string }, { classified: number; checked: number; cursor?: string }];
  /** Finds where a remembered message is now */
  'records.locate': [{ accountId: string; key: string }, { folderId: string; id: string }];
  /** Turns a plain sentence into filters. Only the sentence is sent to the model, never mail. */
  'records.ask': [{ accountId: string; question: string }, SmartQuery];
  'mail.get': [{ accountId: string; folderId: string; id: string }, MessageFull];
  'mail.attachment': [{ accountId: string; folderId: string; id: string; attachmentId: string }, AttachmentData];
  'mail.flag': [{ accountId: string; folderId: string; ids: string[]; patch: FlagPatch }, null];
  'mail.move': [{ accountId: string; folderId: string; ids: string[]; targetId: string }, null];
  /** Moves to trash; permanent if already in trash */
  'mail.delete': [{ accountId: string; folderId: string; ids: string[] }, null];
  'mail.send': [{ accountId: string; message: OutgoingMessage; answered?: MessageRef; draft?: MessageRef }, { warning?: string }];
  'mail.saveDraft': [{ accountId: string; message: OutgoingMessage; replaces?: MessageRef }, MessageRef | null];
  'ai.settings': [undefined, AiSettingsView];
  /** key: string = store, '' = remove, omitted = keep */
  'ai.save': [{ settings: AiSettings; keys: Partial<Record<AiProviderId, string>> }, AiSettingsView];
  'ai.models': [{ provider: AiProviderId; key?: string; baseUrl?: string }, string[]];
  /** Streams 'ai.delta' events tagged with streamId, resolves with the full text */
  'ai.run': [{ streamId: string; task: AiTask }, { text: string }];
  'ai.cancel': [{ streamId: string }, null];
  'ai.triage': [{ items: { id: string; from: string; subject: string; preview: string }[]; lang: 'ar' | 'en' }, TriageResult[]];
  'decide.settings': [undefined, DecideView];
  /** key: string = store, '' = remove, omitted = keep */
  'decide.save': [{ settings: DecideSettings; keys: Partial<Record<DecideProviderId, string>> }, DecideView];
  'decide.models': [{ provider: DecideProviderId }, string[]];
  'decide.email': [{ email: string }, Decision];
  'calendar.list': [undefined, CalendarEvent[]];
  'calendar.save': [{ event: CalendarEvent }, CalendarEvent];
  'calendar.remove': [{ id: string }, null];
  /** Where the message behind an event is now */
  'calendar.locate': [{ id: string }, { folderId: string; id: string }];
  /** Appointments and deadlines a message mentions. Nothing is saved. */
  'calendar.find': [{ email: string }, EventDraft[]];
  'update.check': [undefined, UpdateStatus];
  /** Replaces the installed files; the extension must reload afterwards */
  'update.install': [undefined, { version: string }];
}
export type RpcMethod = keyof Rpc;
export type RpcParams<M extends RpcMethod> = Rpc[M][0];
export type RpcResult<M extends RpcMethod> = Rpc[M][1];

export interface EngineEvents {
  /** A pin changed or new mail was classified in the background */
  'records.changed': { accountId: string };
  'ai.delta': { streamId: string; text: string };
  'mail.new': { accountId: string; folderId: string; count: number; latest?: { from: string; subject: string } };
  'calendar.changed': null;
  'calendar.due': { title: string; start: string; allDay: boolean; place: string };
  'update.available': UpdateStatus;
  /** Another browser or an installer replaced the files on disk */
  'files.changed': { version: string };
}

export type ErrorCode = 'auth' | 'signin' | 'network' | 'tls' | 'handshake' | 'not_found' | 'ai_key' | 'ai' | 'cancelled' | 'invalid' | 'internal';
export interface RpcRequest { id: string; method: RpcMethod; params?: unknown }
export type EngineMessage =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: { code: ErrorCode; message: string } }
  | { event: keyof EngineEvents; data: unknown };
/** Chrome caps host→extension messages at 1 MB, so long JSON is split into parts. */
export interface ChunkFrame { chunk: string; i: number; n: number; data: string }
