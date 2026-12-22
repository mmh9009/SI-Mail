import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { UpdateStatus } from '../../shared/types.ts';
import { NATIVE, VERSION, type AppConfig } from './config.ts';
import { MailError } from './errors.ts';

const MAX_MANIFEST = 200_000;
const MAX_PACKAGE = 60_000_000;
const MAX_UNPACKED = 200_000_000;

/** The JSON file at updateUrl. Everything except `package` can be edited by hand after publishing. */
interface Manifest {
  version: string;
  /** true = everyone below `version` must update before continuing */
  mandatory?: boolean;
  /** Versions below this one must update, even when `mandatory` is false */
  minVersion?: string;
  notes?: { ar?: string[]; en?: string[] };
  /** Page to open when the update cannot be installed automatically */
  page?: string;
  package?: { url: string; sha256: string; signature: string };
}

export const signedText = (version: string, sha256: string) => Buffer.from(`si-mail update\n${version}\n${sha256.toLowerCase()}`);

export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/** Loopback is allowed so a release can be tried on the developer's own machine. */
function safeUrl(text: string, base?: string): URL {
  let u: URL;
  try { u = new URL(text, base); } catch { throw new MailError('invalid', 'Invalid update address'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && u.hostname === '127.0.0.1')) throw new MailError('invalid', 'Update addresses must use https://');
  return u;
}

async function download(url: URL, max: number): Promise<Buffer> {
  try {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(max > MAX_MANIFEST ? 180_000 : 20_000) });
    safeUrl(res.url);
    if (!res.ok || !res.body) throw new MailError('network', `Update server answered ${res.status}`);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of res.body) {
      if ((size += part.length) > max) throw new MailError('invalid', 'The update file is too large');
      parts.push(part);
    }
    return Buffer.concat(parts);
  } catch (e) { throw e instanceof MailError ? e : new MailError('network', 'Could not reach the update server'); }
}

const isVersion = (v: unknown): v is string => typeof v === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v);
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 20).map((x) => x.slice(0, 300)) : []);

export class Updater {
  private config: AppConfig;
  /** Installation folder holding engine/ and extension/; undefined when running from source. */
  private base?: string;
  private current: string;
  private installing?: Promise<{ version: string }>;
  last?: UpdateStatus;

  constructor(config: AppConfig, base?: string, current = VERSION) { this.config = config; this.base = base; this.current = current; }

  private async manifest(): Promise<Manifest> {
    let m: Manifest;
    const raw = await download(safeUrl(this.config.updateUrl), MAX_MANIFEST);
    try { m = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as Manifest; } catch { throw new MailError('invalid', 'The update file is not valid JSON'); }
    if (!isVersion(m?.version) || (m.minVersion !== undefined && !isVersion(m.minVersion))) throw new MailError('invalid', 'The update file has no valid version number');
    return m;
  }

  async check(): Promise<UpdateStatus> {
    const none: UpdateStatus = { configured: !!this.config.updateUrl, current: this.current, available: false, mandatory: false, canInstall: false, notes: { ar: [], en: [] } };
    if (!none.configured) return (this.last = none);
    const m = await this.manifest();
    const available = newer(m.version, this.current);
    const canInstall = available && !!m.package && !!this.config.updatePublicKey && !!this.base;
    let page: string | undefined;
    try { page = m.page ? safeUrl(m.page).href : undefined; } catch { /* a bad link is simply not offered */ }
    // Blocking the app without offering a way out would lock people out of their mail.
    const mandatory = available && (canInstall || !!page) && (m.mandatory === true || (!!m.minVersion && newer(m.minVersion, this.current)));
    return (this.last = { ...none, latest: m.version, available, mandatory, canInstall, page, notes: { ar: lines(m.notes?.ar), en: lines(m.notes?.en) } });
  }

  install(): Promise<{ version: string }> {
    this.installing ??= this.apply().finally(() => { this.installing = undefined; });
    return this.installing;
  }

  private async apply(): Promise<{ version: string }> {
    if (!this.base) throw new MailError('invalid', 'Updates need an installed engine');
    const m = await this.manifest();
    if (!newer(m.version, this.current)) throw new MailError('invalid', 'Already up to date');
    if (!m.package) throw new MailError('invalid', 'This release has no package');
    const data = await download(safeUrl(m.package.url, this.config.updateUrl), MAX_PACKAGE);
    const sha256 = createHash('sha256').update(data).digest('hex');
    const key = createPublicKey({ key: Buffer.from(this.config.updatePublicKey, 'base64'), format: 'der', type: 'spki' });
    if (sha256 !== String(m.package.sha256).toLowerCase() || !verify(null, signedText(m.version, sha256), key, Buffer.from(String(m.package.signature), 'base64'))) {
      throw new MailError('invalid', 'The update is not signed by the publisher, so it was not installed');
    }
    const pack = JSON.parse((await promisify(gunzip)(data, { maxOutputLength: MAX_UNPACKED })).toString()) as { version: string; native: string; files: Record<string, string> };
    if (pack.version !== m.version) throw new MailError('invalid', 'The package does not match its version number');
    if (pack.native !== NATIVE) throw new MailError('invalid', 'This update needs a full reinstall');
    await this.replace(pack.files);
    return { version: m.version };
  }

  /** Stages everything first, then swaps; a failed swap restores the previous version. */
  private async replace(files: Record<string, string>): Promise<void> {
    const base = this.base!;
    const staged = join(base, 'update.new'), old = join(base, 'update.old');
    if (!files['engine/engine.mjs'] || !files['extension/manifest.json']) throw new MailError('invalid', 'The package is incomplete');
    await Promise.all([staged, old].map((d) => rm(d, { recursive: true, force: true })));
    for (const [name, content] of Object.entries(files)) {
      const target = resolve(staged, name);
      if (!target.startsWith(staged + sep) || !/^(engine\/engine\.mjs$|extension\/)/.test(name)) throw new MailError('invalid', 'The package contains an unexpected file');
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(content, 'base64'));
    }
    await mkdir(old, { recursive: true });
    const undo: (() => Promise<void>)[] = [];
    try {
      for (const [name, backup] of [['extension', 'extension'], ['engine/engine.mjs', 'engine.mjs']] as const) {
        await rename(join(base, name), join(old, backup));
        undo.unshift(async () => { await rm(join(base, name), { recursive: true, force: true }); await rename(join(old, backup), join(base, name)); });
        await rename(join(staged, name), join(base, name));
      }
    } catch (e) {
      for (const u of undo) await u();
      throw new MailError('internal', `The update could not be installed: ${(e as Error).message}`);
    }
    await Promise.all([staged, old].map((d) => rm(d, { recursive: true, force: true }).catch(() => {})));
  }
}

/** Version of the extension files on disk; differs from the running one when the browser loaded another folder. */
export async function extensionVersion(base?: string): Promise<string | undefined> {
  try { return (JSON.parse(await readFile(join(base!, 'extension/manifest.json'), 'utf8')) as { version: string }).version; } catch { return undefined; }
}
