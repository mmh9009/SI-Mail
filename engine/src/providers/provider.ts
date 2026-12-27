import type {
  AttachmentData, FlagPatch, Folder, ListQuery, MessageFull, MessagePage, MessageRef, MessageSummary, OutgoingMessage,
} from '../../../shared/types.ts';

export interface NewMail { folderId: string; count: number; latest?: { from: string; subject: string } }

/** One connected mailbox. Methods throw MailError. All ids are opaque strings to callers. */
export interface MailProvider {
  listFolders(): Promise<Folder[]>;
  /** Newest first. */
  listMessages(q: ListQuery): Promise<MessagePage>;
  /** List fields for known IDs in this folder, skipping messages no longer present. */
  getSummaries(folderId: string, ids: string[]): Promise<MessageSummary[]>;
  /** Where this folder holds the message with that Message-ID, if it does */
  findByMessageId(folderId: string, messageId: string): Promise<string | undefined>;
  /** Messages of this folder that answer the one with that Message-ID */
  findReplies(folderId: string, messageId: string): Promise<string[]>;
  /** Must NOT mark the message as read. */
  getMessage(folderId: string, id: string): Promise<MessageFull>;
  getAttachment(folderId: string, id: string, attachmentId: string): Promise<AttachmentData>;
  setFlags(folderId: string, ids: string[], patch: FlagPatch): Promise<void>;
  move(folderId: string, ids: string[], targetId: string): Promise<void>;
  /** Move to trash; permanent when folderId is already the trash. */
  remove(folderId: string, ids: string[]): Promise<void>;
  /** Sends and keeps a copy in Sent. Returns a warning if it was sent but the copy failed. */
  send(m: OutgoingMessage): Promise<{ warning?: string }>;
  /** Returns the new draft's location when the server reports it. Deletes `replaces` only after the new one is stored. */
  saveDraft(m: OutgoingMessage, replaces?: MessageRef): Promise<MessageRef | null>;
  /** Watches the inbox and calls back on new messages until close(). Must not throw; retries on its own. */
  watch(onNew: (n: NewMail) => void): void;
  close(): Promise<void>;
}
