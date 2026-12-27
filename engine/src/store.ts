import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import type { AccountConfig, AiSettings, DecideSettings } from '../../shared/types.ts';

export function dataDir(): string {
  if (process.env.SI_MAIL_DATA_DIR) return process.env.SI_MAIL_DATA_DIR;
  const home = homedir();
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support', 'SI-Mail');
  if (platform() === 'win32') return join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'SI-Mail');
  return join(process.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'si-mail');
}

interface Config { accounts: AccountConfig[]; ai: AiSettings; decide: DecideSettings }

const DEFAULTS: Config = {
  accounts: [],
  ai: {
    active: 'anthropic',
    providers: {
      anthropic: { fastModel: 'claude-haiku-5-5', smartModel: 'claude-sonnet-5-6' },
      // Chosen by the user from the provider's live model list.
      openai: { fastModel: '', smartModel: '' },
      gemini: { fastModel: '', smartModel: '' },
      deepseek: { fastModel: 'deepseek-flash', smartModel: 'deepseek-v4-pro' },
    },
  },
  decide: { active: 'off', auto: true, models: { jev: 'jev-latest', openai: 'gpt-6-luna' }, labels: [], automation: { forwardSpam: false, forwardTo: '', reply: false, rules: [] } },
};

/** Non-secret settings in a JSON file. Secrets live in the vault only. */
export class Store {
  readonly dir: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dir = dataDir()) { this.dir = dir; }

  /** Always read from disk: every browser or profile runs its own engine over the same file. */
  async get(): Promise<Config> {
    let text: string | undefined;
    try { text = await readFile(join(this.dir, 'config.json'), 'utf8'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const c: Config = { ...structuredClone(DEFAULTS), ...(text ? JSON.parse(text) as Partial<Config> : {}) };
    // A file saved before a provider was added has no entry for it.
    c.ai.providers = { ...structuredClone(DEFAULTS.ai.providers), ...c.ai.providers };
    c.decide.automation ??= structuredClone(DEFAULTS.decide.automation);
    // Model names saved while Jev went through OpenRouter ('typesafe/…') mean nothing to TypeSafe.
    if (c.decide.models.jev.includes('/')) c.decide.models.jev = DEFAULTS.decide.models.jev;
    return c;
  }

  update(fn: (c: Config) => void): Promise<void> {
    const next = this.queue.then(async () => {
      const draft = await this.get();
      fn(draft);
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = join(this.dir, 'config.json');
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(draft, null, 2), { mode: 0o600 });
      await rename(tmp, file);
    });
    this.queue = next.catch(() => {});
    return next;
  }
}

/** Secret storage. Backed by macOS Keychain / Windows Credential Manager / Secret Service. */
export interface Vault {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const SERVICE = 'SI-Mail';

export async function systemVault(): Promise<Vault> {
  const { AsyncEntry } = await import('@napi-rs/keyring');
  const entry = (k: string) => new AsyncEntry(SERVICE, k);
  return splitting({
    get: async (k) => (await entry(k).getPassword()) ?? null,
    set: (k, v) => entry(k).setPassword(v),
    delete: async (k) => { await entry(k).deletePassword().catch(() => {}); },
  });
}

const PART = 1000;
const MARK = '\u0001parts:';
/** Windows Credential Manager holds about 1,280 characters per entry; Microsoft sign-in tokens can be longer. */
export function splitting(v: Vault): Vault {
  const count = (s: string | null) => (s?.startsWith(MARK) ? Number(s.slice(MARK.length)) : 0);
  return {
    get: async (k) => {
      const head = await v.get(k);
      const n = count(head);
      if (!n) return head;
      const parts = await Promise.all(Array.from({ length: n }, (_, i) => v.get(`${k}#${i}`)));
      return parts.includes(null) ? null : parts.join('');
    },
    set: async (k, value) => {
      const before = count(await v.get(k));
      const n = value.length > PART ? Math.ceil(value.length / PART) : 0;
      for (let i = 0; i < n; i++) await v.set(`${k}#${i}`, value.slice(i * PART, (i + 1) * PART));
      await v.set(k, n ? MARK + n : value);
      for (let i = n; i < before; i++) await v.delete(`${k}#${i}`);
    },
    delete: async (k) => {
      const n = count(await v.get(k));
      await v.delete(k);
      for (let i = 0; i < n; i++) await v.delete(`${k}#${i}`);
    },
  };
}

export function memoryVault(): Vault {
  const m = new Map<string, string>();
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => { m.set(k, v); },
    delete: async (k) => { m.delete(k); },
  };
}
