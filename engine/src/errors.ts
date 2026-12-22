import type { ErrorCode } from '../../shared/types.ts';

/** An error whose message is safe and useful to show to the user. */
export class MailError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.code = code;
  }
}

const TLS = /CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET_ISSUER)|ERR_TLS|certificate/i;
/** The secure connection failed before any certificate was judged: wrong server name, port or encryption type. */
const HANDSHAKE = /EPROTO|ERR_SSL|SSL routines|unrecognized name/i;
const NET = /ENOTFOUND|ECONN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE|ESOCKET|timed? ?out|socket|Greeting|NoConnection/i;

/** Maps socket/TLS failures to a typed error; anything else is 'internal'. */
export function toMailError(e: unknown): MailError {
  if (e instanceof MailError) return e;
  const err = e as { code?: string; message?: string; responseText?: string; authenticationFailed?: boolean };
  const message = err?.responseText || err?.message || String(e);
  const probe = `${err?.code ?? ''} ${message}`;
  if (err?.authenticationFailed || err?.code === 'EAUTH') return new MailError('auth', message, { cause: e });
  if (HANDSHAKE.test(probe)) return new MailError('handshake', message, { cause: e });
  if (TLS.test(probe)) return new MailError('tls', message, { cause: e });
  if (NET.test(probe)) return new MailError('network', message, { cause: e });
  return new MailError('internal', message, { cause: e });
}
