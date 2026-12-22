import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AccountConfig, OAuthId } from '../../shared/types.ts';
import type { OAuthClient, OAuthEndpoints } from './config.ts';
import { MailError } from './errors.ts';

const PERSONAL_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
const SIGN_IN_MS = 5 * 60_000;

const PROVIDERS: Record<OAuthId, OAuthEndpoints & { name: string; loopback: string; scope: string; extra: Record<string, string> }> = {
  google: {
    name: 'Google', loopback: '127.0.0.1',
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://mail.google.com/',
    // Google returns a refresh token only for offline access with a fresh consent.
    extra: { access_type: 'offline', prompt: 'consent' },
    imap: { host: 'imap.gmail.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
  },
  microsoft: {
    // Microsoft ignores the port only for redirect URIs registered as http://localhost.
    name: 'Microsoft', loopback: 'localhost',
    authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    extra: { prompt: 'select_account' },
    imap: { host: 'outlook.office365.com', port: 993, security: 'tls' }, smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' },
    smtpPersonal: { host: 'smtp-mail.outlook.com', port: 587, security: 'starttls' },
  },
};

const providerFor = (id: OAuthId, client: OAuthClient) => {
  if (!Object.hasOwn(PROVIDERS, id)) throw new MailError('invalid', 'Unknown sign-in provider');
  if (!client?.clientId) throw new MailError('invalid', `Sign-in with ${PROVIDERS[id].name} is not set up in si-mail.config.json`);
  return { ...PROVIDERS[id], ...client.endpoints };
};

interface TokenReply { access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number; error?: string; error_description?: string }

async function tokenRequest(id: OAuthId, client: OAuthClient, params: Record<string, string>): Promise<TokenReply> {
  const p = providerFor(id, client);
  let res: Response, reply: TokenReply;
  try {
    res = await fetch(p.tokenUrl, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
      body: new URLSearchParams({ client_id: client.clientId, ...(client.clientSecret ? { client_secret: client.clientSecret } : {}), ...params }),
    });
    reply = await res.json() as TokenReply;
  } catch { throw new MailError('network', `Could not reach ${p.name} to sign in`); }
  if (res.ok && reply.access_token) return reply;
  // Only a rejected grant means "sign in again"; anything else is a setup or service problem worth showing as is.
  throw new MailError(reply.error === 'invalid_grant' ? 'signin' : res.status >= 500 ? 'network' : 'invalid', `${p.name}: ${reply.error_description ?? reply.error ?? res.status}`);
}

/** Hands out access tokens for one account, refreshing them when they are about to expire. */
export class TokenSource {
  private cached?: { token: string; until: number };
  private refreshing?: Promise<string>;
  private id: OAuthId;
  private client: OAuthClient;
  private load: () => Promise<string | null>;
  private save: (refreshToken: string) => Promise<void>;

  constructor(id: OAuthId, client: OAuthClient, load: () => Promise<string | null>, save: (refreshToken: string) => Promise<void>, first?: TokenReply) {
    this.id = id; this.client = client; this.load = load; this.save = save;
    if (first) this.remember(first);
  }

  get = (): Promise<string> => {
    if (this.cached && Date.now() < this.cached.until) return Promise.resolve(this.cached.token);
    this.refreshing ??= this.refresh().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  };

  private remember(r: TokenReply): string {
    this.cached = { token: r.access_token!, until: Date.now() + ((r.expires_in ?? 3600) - 120) * 1000 };
    return r.access_token!;
  }

  private async refresh(): Promise<string> {
    const refreshToken = await this.load();
    if (!refreshToken) throw new MailError('signin', 'Sign in again');
    const reply = await tokenRequest(this.id, this.client, { grant_type: 'refresh_token', refresh_token: refreshToken });
    if (reply.refresh_token && reply.refresh_token !== refreshToken) await this.save(reply.refresh_token);
    return this.remember(reply);
  }
}

export interface SignInResult {
  email: string;
  username: string;
  refreshToken: string;
  reply: TokenReply;
  imap: NonNullable<AccountConfig['imap']>;
  smtp: NonNullable<AccountConfig['smtp']>;
}
export interface SignInFlow { id: string; url: string; done: Promise<SignInResult>; cancel: () => void }

/** Authorization-code flow with PKCE; the provider redirects the browser to a one-time loopback address. */
export async function beginSignIn(id: OAuthId, client: OAuthClient, hint?: string): Promise<SignInFlow> {
  const p = providerFor(id, client);
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  let settle!: (r: { code: string } | { error: MailError }) => void;
  const answer = new Promise<{ code: string } | { error: MailError }>((r) => { settle = r; });

  const onRequest: http.RequestListener = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Requests without our state (favicon, port scans, forged redirects) must not end the sign-in.
    if (url.pathname !== '/' || url.searchParams.get('state') !== state) { res.writeHead(404).end(); return; }
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", Connection: 'close' });
    res.end(page(!!code));
    settle(code ? { code } : { error: new MailError(error === 'access_denied' ? 'cancelled' : 'invalid', url.searchParams.get('error_description') ?? error ?? 'Sign-in failed') });
  };
  const v4 = http.createServer(onRequest);
  await new Promise<void>((ok, no) => v4.once('error', no).listen(0, '127.0.0.1', ok));
  const port = (v4.address() as AddressInfo).port;
  // "localhost" may resolve to IPv6 first; a machine without IPv6 simply falls back to the listener above.
  const v6 = p.loopback === 'localhost' ? http.createServer(onRequest).on('error', () => {}).listen(port, '::1') : undefined;
  const redirect = `http://${p.loopback}:${port}`;
  const timer = setTimeout(() => settle({ error: new MailError('cancelled', 'Sign-in timed out') }), SIGN_IN_MS);

  const url = new URL(p.authUrl);
  for (const [k, v] of Object.entries({
    client_id: client.clientId, response_type: 'code', redirect_uri: redirect, scope: p.scope, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', ...p.extra, ...(hint ? { login_hint: hint } : {}),
  })) url.searchParams.set(k, v);

  const done = (async (): Promise<SignInResult> => {
    let got;
    try { got = await answer; } finally { clearTimeout(timer); v4.close(); v6?.close(); }
    if ('error' in got) throw got.error;
    const reply = await tokenRequest(id, client, { grant_type: 'authorization_code', code: got.code, redirect_uri: redirect, code_verifier: verifier });
    if (!reply.refresh_token) throw new MailError('invalid', `${p.name} did not grant lasting access`);
    const who = claims(reply.id_token);
    const email = who.email ?? who.preferred_username;
    if (!email?.includes('@')) throw new MailError('invalid', `${p.name} did not return an email address`);
    const personal = who.tid === PERSONAL_TENANT && p.smtpPersonal;
    return { email, username: id === 'microsoft' ? who.preferred_username ?? email : email, refreshToken: reply.refresh_token, reply, imap: p.imap, smtp: personal || p.smtp };
  })();
  done.catch(() => { /* reported to whoever awaits it */ });
  return { id: randomUUID(), url: url.href, done, cancel: () => settle({ error: new MailError('cancelled', 'Cancelled') }) };
}

/** The ID token comes straight from the provider over TLS, so its signature needs no separate check. */
function claims(idToken?: string): { email?: string; preferred_username?: string; tid?: string } {
  try { return JSON.parse(Buffer.from(idToken!.split('.')[1]!, 'base64url').toString()); } catch { return {}; }
}

const page = (ok: boolean) => `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>SI-Mail</title><style>body{font:17px system-ui;display:grid;place-content:center;min-height:90vh;text-align:center;background:#f2f7f6;color:#07343a}</style><h1>${ok ? 'تم تسجيل الدخول' : 'لم يكتمل تسجيل الدخول'}</h1><p>ارجع لتبويب SI-Mail، ويمكنك إغلاق هذه الصفحة.</p><p dir="ltr">${ok ? 'Signed in' : 'Sign-in was not completed'}. Return to the SI-Mail tab; you can close this page.</p></html>`;
