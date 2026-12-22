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
  subject: string;
  from: Address;
  to: Address[];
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
}
export interface MessagePage { items: MessageSummary[]; nextCursor?: string }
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
}
/** The message being answered/forwarded, so the engine can mark it as answered. */
export interface MessageRef { folderId: string; id: string }

// ---------- AI ----------
export type AiProviderId = 'anthropic' | 'openai' | 'gemini';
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
/** 'jev' = TypeSafe Jev (and other decision models) through OpenRouter */
export type DecideProviderId = 'jev' | 'openai';
export type Topic = 'finance' | 'claims' | 'patients' | 'meeting' | 'hr' | 'it' | 'legal' | 'sales' | 'marketing' | 'notice' | 'other';
export type NextStep = 'reply' | 'approve' | 'task' | 'schedule' | 'read' | 'archive' | 'junk';
/** A label the user defined; the model decides which messages it fits. */
export interface MailLabel { name: string; when: string }
export interface DecideSettings {
  active: DecideProviderId | 'off';
  /** Classify a message as soon as it is opened */
  auto: boolean;
  models: Record<DecideProviderId, string>;
  labels: MailLabel[];
}
export type DecideView = DecideSettings & { hasKey: Record<DecideProviderId, boolean> };
export interface Decision {
  /** Undefined when the model was not sure enough */
  priority?: TriagePriority;
  topic?: Topic;
  next?: NextStep;
  needsReply: boolean;
  deadline: boolean;
  phishing: boolean;
  sensitive: boolean;
  labels: string[];
}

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
  'update.check': [undefined, UpdateStatus];
  /** Replaces the installed files; the extension must reload afterwards */
  'update.install': [undefined, { version: string }];
}
export type RpcMethod = keyof Rpc;
export type RpcParams<M extends RpcMethod> = Rpc[M][0];
export type RpcResult<M extends RpcMethod> = Rpc[M][1];

export interface EngineEvents {
  'ai.delta': { streamId: string; text: string };
  'mail.new': { accountId: string; folderId: string; count: number; latest?: { from: string; subject: string } };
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
