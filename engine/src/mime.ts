import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type { AccountConfig, Address, OutgoingMessage } from '../../shared/types.ts';

const toAddr = (a: Address) => ({ name: a.name, address: a.address });

/** Options understood by both nodemailer transports and MailComposer. */
export function mailOptions(account: AccountConfig, m: OutgoingMessage) {
  return {
    from: { name: account.name, address: account.email },
    to: m.to.map(toAddr), cc: m.cc.map(toAddr), bcc: m.bcc.map(toAddr),
    subject: m.subject, html: m.html, text: m.text,
    messageId: m.messageId, inReplyTo: m.inReplyTo, references: m.references?.length ? m.references : undefined,
    attachments: m.attachments.map((a) => ({
      filename: a.filename, contentType: a.mime, content: Buffer.from(a.base64, 'base64'),
      ...(a.contentId ? { cid: a.contentId, contentDisposition: 'inline' as const } : {}),
    })),
    ...(m.auto ? { headers: { 'Auto-Submitted': m.auto === 'reply' ? 'auto-replied' : 'auto-generated', 'X-Auto-Response-Suppress': 'All', 'X-SI-Mail-Auto': m.auto } } : {}),
    // Never let message content make the engine read local files or fetch URLs.
    disableFileAccess: true, disableUrlAccess: true,
  };
}

/** Raw RFC 822 bytes. Bcc is kept only when asked (drafts and the Sent copy). */
export async function buildMime(account: AccountConfig, m: OutgoingMessage, keepBcc: boolean): Promise<Buffer> {
  const node = new MailComposer(mailOptions(account, m)).compile();
  node.keepBcc = keepBcc;
  return node.build();
}
