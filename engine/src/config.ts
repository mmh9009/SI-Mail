import pkg from '../../package.json' with { type: 'json' };
import file from '../../si-mail.config.json' with { type: 'json' };
import type { OAuthId } from '../../shared/types.ts';

export interface OAuthClient {
  clientId: string;
  /** Google issues one even to desktop apps and documents it as not confidential. */
  clientSecret?: string;
  /** Set by tests only; the real addresses are fixed in oauth.ts. */
  endpoints?: Partial<OAuthEndpoints>;
}
export interface OAuthEndpoints { authUrl: string; tokenUrl: string; imap: Endpoint; smtp: Endpoint; smtpPersonal?: Endpoint }
interface Endpoint { host: string; port: number; security: 'tls' | 'starttls' | 'none' }

/** Built into the engine from si-mail.config.json. */
export interface AppConfig { updateUrl: string; updatePublicKey: string; oauth: Record<OAuthId, OAuthClient>; /** Tests only */ decideUrl?: string }

export const VERSION: string = pkg.version;
/** Native modules are not part of an update package, so a release must match the installed one. */
export const NATIVE: string = pkg.dependencies['@napi-rs/keyring'];
export const appConfig: AppConfig = file;
