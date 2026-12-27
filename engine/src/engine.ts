import { randomUUID } from 'node:crypto';
import { platform } from 'node:os';
import { join } from 'node:path';
import type {
  AccountConfig, AiProviderId, AiSettingsView, AutoAction, Automation, DecideProviderId, DecideView, Decision, EngineEvents, Folder, MailRecord, MessageFull, MessageSummary, OAuthId, Rpc, RpcMethod, RpcParams, RpcResult, ServerEndpoint, SmartQuery, TriageResult,
} from '../../shared/types.ts';
import { myAddresses } from '../../shared/colors.ts';
import { normalize, recordKey } from '../../shared/search.ts';
import { decide, decidePriority, decisionModels, type DecideConnection } from './ai/decide.ts';
import { autoReplyPrompt, buildPrompt, classifyPrompt, eventPrompt, parseDecision, parseEvents, parseSmartQuery, parseTriage, queryPrompt, triagePrompt, type Prompt } from './ai/prompts.ts';
import { listModels, runAi, type AiConnection } from './ai/providers.ts';
import { activeAutomation, activeRules, forwardBlocked, forwardMail, isEmail, replyBlocked, replyMail, replyTarget, ruleFor, unfinished, wantsAction } from './auto.ts';
import { Calendar } from './calendar.ts';
import { appConfig, VERSION, type AppConfig } from './config.ts';
import { MailError } from './errors.ts';
import { beginSignIn, TokenSource, type SignInFlow } from './oauth.ts';
import { EwsProvider } from './providers/ews.ts';
import { ImapProvider, type Secret } from './providers/imap.ts';
import { Records } from './records.ts';
import { findThread } from './thread.ts';
import type { MailProvider } from './providers/provider.ts';
import type { Store, Vault } from './store.ts';
import { extensionVersion, Updater } from './update.ts';

const FIRST_UPDATE_CHECK_MS = 5_000;
const UPDATE_CHECK_MS = 3_600_000;
const FILES_CHECK_MS = 15_000;
const REMINDER_CHECK_MS = 15_000;
/** Messages examined per classify call */
const CLASSIFY_PAGE = 10;
/** Pages an automatic pass goes back, at most */
const SORT_PAGES = 5;
const AI_IDS: AiProviderId[] = ['anthropic', 'openai', 'gemini', 'deepseek'];
const pwKey = (id: string) => `account:${id}`;
const aiKey = (id: AiProviderId) => `ai:${id}`;
const DECIDE_IDS: DecideProviderId[] = ['jev', 'openai'];
const decideKey = (id: DecideProviderId) => `decide:${id}`;

type Emit = <E extends keyof EngineEvents>(event: E, data: EngineEvents[E]) => void;
type Handlers = { [M in RpcMethod]: (p: RpcParams<M>) => Promise<RpcResult<M>> };

export function createProvider(a: AccountConfig, secret: Secret): MailProvider {
  if (a.type !== 'ews') return new ImapProvider(a, secret);
  if (typeof secret !== 'string') throw new MailError('invalid', 'Exchange accounts need a password');
  return new EwsProvider(a, secret);
}

export class Engine {
  private store: Store;
  private vault: Vault;
  private emit: Emit;
  private providers = new Map<string, Promise<MailProvider>>();
  private streams = new Map<string, AbortController>();
  private records: Records;
  private calendar: Calendar;
  private folders = new Map<string, Folder[]>();
  private sorting = new Set<string>();
  private again = new Set<string>();

  private flows = new Map<string, SignInFlow & { provider: OAuthId }>();
  private config: AppConfig;
  private base?: string;
  private updater: Updater;
  private updateTimer?: NodeJS.Timeout;
  private filesTimer?: NodeJS.Timeout;
  private reminderTimer?: NodeJS.Timeout;

  /** `base`: installation folder, when installed. */
  constructor(store: Store, vault: Vault, emit: Emit, { config = appConfig, base }: { config?: AppConfig; base?: string } = {}) {
    this.config = config;
    this.base = base;
    this.updater = new Updater(config, base);
    this.store = store;
    this.records = new Records(store.dir);
    this.calendar = new Calendar(store.dir);
    this.vault = vault;
    this.emit = emit;
  }

  private watchUpdates(delay: number): void {
    this.updateTimer = setTimeout(() => {
      // A failed check is not worth interrupting anyone; the next one retries.
      void this.updater.check().then((s) => { if (s.available) this.emit('update.available', s); }, () => {});
      this.watchUpdates(UPDATE_CHECK_MS);
    }, delay);
    this.updateTimer.unref();
  }

  /** Lets the extension pick up files that something else replaced, instead of asking the user to reload it. */
  private watchFiles(): void {
    let told = VERSION;
    this.filesTimer = setInterval(() => void extensionVersion(this.base).then((version) => {
      if (version && version !== told) { told = version; this.emit('files.changed', { version }); }
    }), FILES_CHECK_MS);
    this.filesTimer.unref();
  }

  private async locate(accountId: string, m: { folderId: string; id: string; messageId?: string }): Promise<{ folderId: string; id: string }> {
    const p = await this.provider(accountId);
    const same = (messageId?: string) => !m.messageId || messageId === m.messageId;
    try { if (same((await p.getMessage(m.folderId, m.id)).messageId)) return { folderId: m.folderId, id: m.id }; } catch (e) { if ((e as MailError).code === 'network') throw e; }
    // It moved: ask each folder for that Message-ID.
    if (m.messageId) for (const f of await this.listFolders(accountId)) {
      const id = await p.findByMessageId(f.id, m.messageId);
      if (id) return { folderId: f.id, id };
    }
    throw new MailError('not_found', 'The message is no longer there');
  }

  private async remindDue(): Promise<void> {
    const due = await this.calendar.due();
    for (const { event: e, start } of due) this.emit('calendar.due', { title: e.title, start: new Date(start).toISOString(), allDay: !!e.allDay, place: e.place });
  }

  /** Connects every account in the background so new-mail notifications work without opening the app. */
  async start(): Promise<void> {
    if (this.config.updateUrl) this.watchUpdates(FIRST_UPDATE_CHECK_MS);
    if (this.base) this.watchFiles();
    this.reminderTimer = setInterval(() => void this.remindDue().catch(() => {}), REMINDER_CHECK_MS);
    this.reminderTimer.unref();
    for (const a of (await this.store.get()).accounts) void this.provider(a.id).then(() => this.sortNew(a.id), () => {});
  }

  async stop(): Promise<void> {
    clearTimeout(this.updateTimer);
    clearInterval(this.filesTimer);
    clearInterval(this.reminderTimer);
    for (const f of this.flows.values()) f.cancel();
    for (const s of this.streams.values()) s.abort();
    await Promise.allSettled([...this.providers.values()].map(async (p) => (await p).close()));
    this.providers.clear();
  }

  handle<M extends RpcMethod>(method: M, params: RpcParams<M>): Promise<RpcResult<M>> {
    if (!Object.hasOwn(this.handlers, method)) throw new MailError('invalid', `Unknown method ${method}`);
    return (this.handlers[method] as (p: RpcParams<M>) => Promise<RpcResult<M>>)(params);
  }

  private provider(accountId: string): Promise<MailProvider> {
    let p = this.providers.get(accountId);
    if (!p) {
      p = (async () => {
        const account = (await this.store.get()).accounts.find((a) => a.id === accountId);
        if (!account) throw new MailError('not_found', 'Account not found');
        const provider = createProvider(account, await this.secret(account));
        provider.watch((n) => { this.emit('mail.new', { accountId, ...n }); void this.sortNew(accountId); });
        return provider;
      })();
      this.providers.set(accountId, p);
      p.catch(() => this.providers.delete(accountId));
    }
    return p;
  }

  private async drop(accountId: string): Promise<void> {
    const p = this.providers.get(accountId);
    this.providers.delete(accountId);
    await p?.then((x) => x.close()).catch(() => {});
  }

  private async secret(account: AccountConfig): Promise<Secret> {
    const key = pwKey(account.id);
    if (account.oauth) return new TokenSource(account.oauth, this.config.oauth[account.oauth], () => this.vault.get(key), (t) => this.vault.set(key, t)).get;
    const password = await this.vault.get(key);
    if (password === null) throw new MailError('auth', 'No saved password for this account');
    return password;
  }

  /** Accounts created by signing in: only the name and signature are editable, never where the token goes. */
  private async signedIn(edited: AccountConfig): Promise<AccountConfig | undefined> {
    const saved = (await this.store.get()).accounts.find((a) => a.id === edited.id);
    if (!edited.oauth && !saved?.oauth) return undefined;
    if (!saved?.oauth) throw new MailError('invalid', 'Use the sign-in button for this account');
    return { ...saved, name: edited.name.trim(), signature: edited.signature, aliases: cleanAliases(edited.aliases) };
  }

  private async password(account: AccountConfig, given?: string): Promise<string> {
    if (given) return given;
    // A stored password may only go to the server it was saved for, never to a newly typed address.
    const saved = (await this.store.get()).accounts.find((a) => a.id === account.id);
    if (saved && servers(saved) === servers(account)) {
      const pw = await this.vault.get(pwKey(account.id));
      if (pw !== null) return pw;
    }
    throw new MailError('invalid', 'Enter the password');
  }

  private async keep(a: AccountConfig, secret?: string): Promise<AccountConfig> {
    if (secret !== undefined) await this.vault.set(pwKey(a.id), secret);
    await this.store.update((c) => {
      const i = c.accounts.findIndex((x) => x.id === a.id);
      if (i >= 0) c.accounts[i] = a; else c.accounts.push(a);
    });
    await this.drop(a.id);
    void this.provider(a.id).catch(() => {});
    return a;
  }

  private async listFolders(accountId: string): Promise<Folder[]> {
    const list = await (await this.provider(accountId)).listFolders();
    this.folders.set(accountId, list);
    return list;
  }

  private async role(accountId: string, folderId: string) {
    return (this.folders.get(accountId) ?? await this.listFolders(accountId)).find((f) => f.id === folderId)?.role;
  }

  /** Adds listed messages to the local index. Drafts keep changing and thrown-away mail is not worth finding. */
  private async remember(accountId: string, list: MessageSummary[], folderId: string): Promise<Record<string, MailRecord>> {
    const role = await this.role(accountId, folderId);
    return this.records.see(accountId, list, role !== 'drafts' && role !== 'trash' && role !== 'junk');
  }

  /** A short one-off question to the writing model. */
  private async answer(prompt: Prompt): Promise<string> {
    return runAi({ ...await this.aiCall(prompt.tier), prompt, signal: AbortSignal.timeout(60_000), onDelta: () => {} });
  }

  /** The decision model when one is set up, otherwise the writing model. */
  private async verdict(email: string) {
    const { decide: d } = await this.store.get();
    if (d.active !== 'off') return decide(await this.decideCall(), email, d.labels, activeRules(d));
    const res = parseDecision(await this.answer(classifyPrompt(email, d.labels)), d.labels);
    if (!res) throw new MailError('ai', 'The model returned an unreadable answer; try again');
    return res;
  }

  /** The verdict on one message, asked for only when there is none yet, or none about these labels. */
  private async judge(accountId: string, m: MessageSummary, labels: string[] = []): Promise<{ full: MessageFull; found: MessageSummary; record: MailRecord; decision: Decision; asked: boolean }> {
    const full = await (await this.provider(accountId)).getMessage(m.folderId, m.id);
    const found = { ...m, messageId: m.messageId ?? full.messageId };
    const old = (await this.records.read()).items[recordKey(accountId, found)];
    if (old?.decision && labels.every((l) => old.decision!.asked?.includes(l))) return { full, found, record: old, decision: old.decision, asked: false };
    const decision = await this.verdict(emailText(full));
    return { full, found, record: await this.records.update(accountId, found, { decision }), decision, asked: true };
  }

  private async classify(accountId: string, list: MessageSummary[]): Promise<number> {
    const labels = (await this.store.get()).decide.labels.map((l) => l.name);
    let n = 0;
    // One at a time: it stays inside rate limits and stops at the first refusal.
    for (const m of list) if ((await this.judge(accountId, m, labels)).asked) n++;
    return n;
  }

  /** New inbox mail, only after the owner switched classification or automation on. */
  private async sortNew(accountId: string): Promise<void> {
    // Mail that arrives during a pass gets one more pass afterwards.
    if (this.sorting.has(accountId)) { this.again.add(accountId); return; }
    this.sorting.add(accountId);
    try {
      do { this.again.delete(accountId); await this.sortInbox(accountId); } while (this.again.has(accountId));
    } catch { /* offline or no key: the next message or app start tries again */ } finally { this.sorting.delete(accountId); this.again.delete(accountId); }
  }

  private async sortInbox(accountId: string): Promise<void> {
    const automation = activeAutomation((await this.store.get()).decide);
    if (!automation && !(await this.records.read()).auto) return;
    const inbox = (await this.listFolders(accountId)).find((f) => f.role === 'inbox');
    if (!inbox) return;
    const p = await this.provider(accountId);
    let cursor: string | undefined, changed = false;
    try {
      for (let i = 0; i < SORT_PAGES; i++) {
        const page = await p.listMessages({ folderId: inbox.id, limit: CLASSIFY_PAGE, cursor });
        const { auto, autoSince, items } = await this.records.read();
        /** Not yet judged, or judged (by opening it, say) but not acted on */
        const open = (r?: MailRecord) => !r?.auto && (!r?.decision || wantsAction(automation!, r.decision));
        const todo = page.items.filter((m) => {
          const r = items[recordKey(accountId, m)];
          return (auto && (!autoSince || m.date >= autoSince) && !r?.decision) || (automation && m.date >= automation.since && open(r));
        });
        for (const m of todo) {
          try {
            const { full, found, record, decision, asked } = await this.judge(accountId, m);
            changed ||= asked;
            if (!automation || m.date < automation.since || record.auto || !wantsAction(automation, decision)) continue;
            const done = await this.act(accountId, full, decision, automation);
            if (done) { await this.records.update(accountId, found, { auto: done }); changed = true; }
          } catch (e) {
            // One message the model refuses must not hold up the others.
            if (!['ai', 'not_found'].includes((e as MailError).code)) throw e;
          }
        }
        // Older pages matter only when everything on this one was new, as after a few days away.
        if (todo.length < page.items.length || !page.nextCursor) break;
        cursor = page.nextCursor;
      }
    } finally { if (changed) this.emit('records.changed', { accountId }); }
  }

  /** Forwards spam or answers by rule. Returns what happened, or nothing when another engine already took the message. */
  private async act(accountId: string, m: MessageFull, d: Decision, a: Automation): Promise<AutoAction | undefined> {
    const { accounts } = await this.store.get();
    const account = accounts.find((x) => x.id === accountId);
    if (!account) return undefined;
    const own = accounts.flatMap(myAddresses), at = new Date().toISOString();
    const p = await this.provider(accountId);

    if (d.spam) {
      const base = { at, to: a.forwardTo };
      const why = forwardBlocked(m, a.forwardTo, own);
      if (why) return { ...base, did: 'skipped', why };
      if (!await this.records.claim(account.email, m)) return undefined;
      try { await p.send({ ...forwardMail(m, d, a.forwardTo, bodyText(m)), auto: 'forward' }); } catch (e) { return { ...base, did: 'failed', error: brief(e) }; }
      return { ...base, did: 'forwarded' };
    }

    const rule = ruleFor(a, d)!;
    const base = { at, to: replyTarget(m).address, rule: rule.id, when: rule.when };
    const why = replyBlocked(m, rule, myAddresses(account), own, Object.values((await this.records.read()).items).filter((r) => r.accountId === accountId));
    if (why) return { ...base, did: 'skipped', why };
    let text = rule.reply;
    if (rule.rewrite) {
      try { text = await this.answer(autoReplyPrompt(emailText(m), rule.reply, account.name)); } catch (e) {
        // Nothing was sent, so a lost connection is worth another try later; anything else is for the owner to see.
        if (['network', 'cancelled'].includes((e as MailError).code)) throw e;
        return { ...base, did: 'failed', error: brief(e) };
      }
    }
    // Claimed as late as possible, but before sending: a crash may lose a reply, never repeat one.
    if (!await this.records.claim(account.email, m)) return undefined;
    const mail = replyMail(account, m, text);
    try {
      if (!rule.send || unfinished(text, rule.reply)) { await p.saveDraft(mail); return { ...base, did: 'drafted' }; }
      await p.send({ ...mail, auto: 'reply' });
    } catch (e) { return { ...base, did: 'failed', error: brief(e) }; }
    await p.setFlags(m.folderId, [m.id], { answered: true }).catch(() => {});
    return { ...base, did: 'replied' };
  }

  private async aiView(): Promise<AiSettingsView> {
    const { ai } = await this.store.get();
    const has = await Promise.all(AI_IDS.map(async (id) => [id, !!(await this.vault.get(aiKey(id)))] as const));
    return { ...ai, hasKey: Object.fromEntries(has) as Record<AiProviderId, boolean> };
  }

  private async decideSecret(id: DecideProviderId): Promise<string | null> {
    const own = await this.vault.get(decideKey(id));
    // A key saved for OpenRouter must never be sent to TypeSafe.
    if (id === 'jev') return own?.startsWith('sk-or-') ? null : own;
    if (own) return own;
    // The writing key works here too, unless it belongs to a custom gateway.
    return (await this.store.get()).ai.providers.openai.baseUrl ? null : this.vault.get(aiKey('openai'));
  }

  private async decideView(): Promise<DecideView> {
    const { decide: d } = await this.store.get();
    return { ...d, hasKey: { jev: !!(await this.decideSecret('jev')), openai: !!(await this.decideSecret('openai')) } };
  }

  private async decideCall(): Promise<DecideConnection> {
    const { decide: d } = await this.store.get();
    if (d.active === 'off') throw new MailError('invalid', 'Choose a decision model in Settings');
    const key = await this.decideSecret(d.active);
    if (!key) throw new MailError('ai_key', 'Add a key for the decision model in Settings');
    return { provider: d.active, key, model: d.models[d.active], baseUrl: this.config.decideUrl };
  }

  private async aiCall(tier: 'fast' | 'smart'): Promise<AiConnection & { model: string }> {
    const { ai } = await this.store.get();
    const cfg = ai.providers[ai.active];
    const key = await this.vault.get(aiKey(ai.active));
    if (!key) throw new MailError('ai_key', 'Add an AI API key in Settings');
    const model = tier === 'fast' ? cfg.fastModel : cfg.smartModel;
    if (!model) throw new MailError('invalid', 'Choose an AI model in Settings');
    return { provider: ai.active, key, baseUrl: cfg.baseUrl, model };
  }

  private handlers: Handlers = {
    'engine.info': async () => ({
      version: VERSION, platform: platform(),
      oauth: { google: !!this.config.oauth.google.clientId, microsoft: !!this.config.oauth.microsoft.clientId },
      extensionDir: this.base && join(this.base, 'extension'), extensionVersion: await extensionVersion(this.base),
    }),

    'accounts.list': async () => (await this.store.get()).accounts,
    'accounts.test': async ({ account, password }) => {
      const signed = await this.signedIn(account);
      const a = signed ?? checkAccount(account);
      const p = createProvider(a, signed ? await this.secret(signed) : await this.password(a, password));
      try {
        const [folders] = await Promise.all([p.listFolders(), p instanceof ImapProvider ? p.verifySmtp() : undefined]);
        return { folders: folders.length };
      } finally { await p.close(); }
    },
    'accounts.save': async ({ account, password }) => {
      const signed = await this.signedIn(account);
      if (signed) return this.keep(signed);
      const a = checkAccount(account);
      const pw = await this.password(a, password);
      if (!a.id) a.id = randomUUID();
      return this.keep(a, pw);
    },
    'accounts.remove': async ({ id }) => {
      await this.drop(id);
      await this.store.update((c) => { c.accounts = c.accounts.filter((a) => a.id !== id); });
      await this.vault.delete(pwKey(id));
      await this.records.forget(id);
      return null;
    },

    'oauth.begin': async ({ provider, email }) => {
      const flow = await beginSignIn(provider, this.config.oauth[provider], email);
      this.flows.set(flow.id, { ...flow, provider });
      return { flowId: flow.id, url: flow.url };
    },
    'oauth.finish': async ({ flowId, name, signature }) => {
      const flow = this.flows.get(flowId);
      if (!flow) throw new MailError('cancelled', 'Sign-in was cancelled');
      try {
        const r = await flow.done;
        // Signing in to an account that is already here renews it instead of adding it twice.
        const old = (await this.store.get()).accounts.find((a) => a.oauth === flow.provider && a.email.toLowerCase() === r.email.toLowerCase());
        const account: AccountConfig = {
          id: old?.id ?? randomUUID(), type: 'imap', oauth: flow.provider, email: r.email, username: r.username, imap: r.imap, smtp: r.smtp,
          name: name.trim() || old?.name || r.email.split('@')[0]!, signature: signature || old?.signature, aliases: old?.aliases,
        };
        let refreshToken = r.refreshToken;
        const p = new ImapProvider(account, new TokenSource(flow.provider, this.config.oauth[flow.provider], async () => refreshToken, async (t) => { refreshToken = t; }, r.reply).get);
        let warning: string | undefined;
        try {
          await p.listFolders();
          // Reading works, so keep the account; some new Outlook.com mailboxes may not send at first.
          await p.verifySmtp().catch((e: Error) => { warning = e.message; });
        } finally { await p.close(); }
        return { account: await this.keep(account, refreshToken), warning };
      } finally { this.flows.delete(flowId); }
    },
    'oauth.cancel': async ({ flowId }) => { this.flows.get(flowId)?.cancel(); this.flows.delete(flowId); return null; },

    'decide.settings': () => this.decideView(),
    'decide.save': async ({ settings: s, keys }) => {
      const automation = checkAutomation(s.automation, (await this.store.get()).accounts);
      for (const id of DECIDE_IDS) {
        const key = keys[id];
        if (key === '') await this.vault.delete(decideKey(id));
        else if (key) await this.vault.set(decideKey(id), key.trim());
      }
      const labels = s.labels.map((l) => ({ name: l.name.trim().slice(0, 40), when: l.when.trim().slice(0, 300), ...(/^#[0-9a-f]{6}$/i.test(l.color ?? '') ? { color: l.color } : {}) })).filter((l) => l.name).slice(0, 20);
      await this.store.update((c) => {
        const what = (active: string, { since: _, ...a }: Automation) => JSON.stringify([active === 'off', a.forwardSpam, a.forwardTo, a.reply, a.rules.map((r) => [r.id, r.on, r.when, r.reply, r.rewrite, r.send])]);
        // New rules are for new mail: nobody expects an answer to last week's messages the moment they press Save.
        const since = what(c.decide.active, c.decide.automation) === what(s.active, automation) ? c.decide.automation.since : new Date().toISOString();
        c.decide = { active: s.active, auto: s.auto, models: { jev: s.models.jev.trim(), openai: s.models.openai.trim() }, labels, automation: { ...automation, since } };
      });
      return this.decideView();
    },
    'decide.models': async ({ provider }) => decisionModels(provider, await this.decideSecret(provider), this.config.decideUrl),
    'decide.email': ({ email }) => this.verdict(email),

    'records.list': async ({ accountId }) => {
      const { auto, items } = await this.records.read();
      // Catches up with mail that arrived while nothing was connected.
      void this.sortNew(accountId);
      return { auto, records: Object.values(items).filter((r) => r.accountId === accountId) };
    },
    'records.update': async ({ accountId, message, patch }) => {
      const record = await this.records.update(accountId, message, patch);
      if (patch.pinnedAt !== undefined) this.emit('records.changed', { accountId });
      return record;
    },
    'records.auto': async ({ on }) => {
      await this.records.setAuto(on);
      return null;
    },
    'records.classify': async ({ accountId, folderId, cursor }) => {
      const page = await (await this.provider(accountId)).listMessages({ folderId, cursor, limit: CLASSIFY_PAGE });
      await this.remember(accountId, page.items, folderId);
      return { classified: await this.classify(accountId, page.items), checked: page.items.length, cursor: page.nextCursor };
    },
    'records.locate': async ({ accountId, key }) => {
      const r = (await this.records.read()).items[key];
      if (!r || r.accountId !== accountId) throw new MailError('not_found', 'Not found');
      const at = await this.locate(accountId, r);
      if (at.id !== r.id || at.folderId !== r.folderId) await this.records.move(key, at.folderId, at.id);
      return at;
    },
    'records.ask': async ({ accountId, question }) => {
      const { items } = await this.records.read();
      const tags = [...new Set(Object.values(items).filter((r) => r.accountId === accountId).flatMap((r) => r.tags))];
      const q = parseSmartQuery(await this.answer(queryPrompt(question, new Date().toISOString().slice(0, 10), tags)));
      if (!q) throw new MailError('ai', 'The model returned an unreadable answer; try again');
      return q;
    },

    'calendar.list': () => this.calendar.list(),
    'calendar.save': async ({ event }) => { const e = await this.calendar.save(event); this.emit('calendar.changed', null); return e; },
    'calendar.remove': async ({ id }) => { await this.calendar.remove(id); this.emit('calendar.changed', null); return null; },
    'calendar.locate': async ({ id }) => {
      const mail = (await this.calendar.list()).find((e) => e.id === id)?.mail;
      if (!mail) throw new MailError('not_found', 'Not found');
      return this.locate(mail.accountId, mail);
    },
    'calendar.find': async ({ email }) => {
      const found = parseEvents(await this.answer(eventPrompt(email, new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone)));
      if (!found) throw new MailError('ai', 'The model returned an unreadable answer; try again');
      return found;
    },

    'update.check': () => this.updater.check(),
    'update.install': () => this.updater.install(),

    'mail.folders': ({ accountId }) => this.listFolders(accountId),
    'mail.list': async ({ accountId, query }) => {
      const p = await this.provider(accountId);
      const page = await p.listMessages({ ...query, limit: Math.min(Math.max(query.limit, 1), 100) });
      // The index is an extra: it must never keep mail from showing.
      const records = await this.remember(accountId, page.items, query.folderId).catch(() => undefined);
      if (!query.includePinned || query.cursor || query.search) return { ...page, records };
      try {
        const { items } = await this.records.read();
        const listed = new Set(page.items.map((m) => m.id));
        const wanted = new Map(Object.values(items).filter((r) => r.pinnedAt && r.accountId === accountId && r.folderId === query.folderId && !listed.has(r.id)).map((r) => [r.id, r]));
        const pinned = wanted.size ? (await p.getSummaries(query.folderId, [...wanted.keys()])).filter((m) =>
          wanted.get(m.id)?.key === recordKey(accountId, m) && (!query.unreadOnly || !m.seen) && (!query.flaggedOnly || m.flagged)) : [];
        return { ...page, pinned, records: { ...records, ...Object.fromEntries(pinned.map((m) => [m.id, wanted.get(m.id)!])) } };
      } catch {
        return { ...page, records };
      }
    },
    'mail.thread': async ({ accountId, folderId, id }) => {
      const p = await this.provider(accountId);
      const me = (await this.store.get()).accounts.find((a) => a.id === accountId)!.email;
      return findThread(p, await this.listFolders(accountId), await p.getMessage(folderId, id), me);
    },
    'mail.searchAll': async ({ accountId, query }) => {
      const p = await this.provider(accountId);
      const folders = (await this.listFolders(accountId)).filter((f) => f.role !== 'drafts' && f.role !== 'trash' && f.role !== 'junk').slice(0, 30);
      const found = new Map<string, MessageSummary>();
      const records: Record<string, MailRecord> = {};
      for (const search of serverSearches(query)) {
        for (const f of folders) {
          const items = (await p.listMessages({ folderId: f.id, limit: 30, search })).items
            .filter((m) => (!query.after || m.date.slice(0, 10) >= query.after) && (!query.before || m.date.slice(0, 10) <= query.before))
            .filter((m) => !query.from || normalize(`${m.from.name} ${m.from.address}`).includes(normalize(query.from)));
          Object.assign(records, Object.fromEntries(Object.values(await this.remember(accountId, items, f.id)).map((r) => [r.key, r])));
          for (const m of items) found.set(recordKey(accountId, m), m);
        }
      }
      return { items: [...found.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 100), records };
    },
    'mail.get': async ({ accountId, folderId, id }) => (await this.provider(accountId)).getMessage(folderId, id),
    'mail.attachment': async ({ accountId, folderId, id, attachmentId }) => (await this.provider(accountId)).getAttachment(folderId, id, attachmentId),
    'mail.flag': async ({ accountId, folderId, ids, patch }) => { if (ids.length) await (await this.provider(accountId)).setFlags(folderId, ids, patch); return null; },
    'mail.move': async ({ accountId, folderId, ids, targetId }) => { if (ids.length) await (await this.provider(accountId)).move(folderId, ids, targetId); return null; },
    'mail.delete': async ({ accountId, folderId, ids }) => { if (ids.length) await (await this.provider(accountId)).remove(folderId, ids); return null; },
    'mail.send': async ({ accountId, message, answered, draft }) => {
      if (!message.to.length && !message.cc.length && !message.bcc.length) throw new MailError('invalid', 'Add at least one recipient');
      const p = await this.provider(accountId);
      const res = await p.send(message);
      // Already sent: housekeeping failures must not look like a failed send.
      if (answered) await p.setFlags(answered.folderId, [answered.id], { answered: true }).catch(() => {});
      if (draft) await p.remove(draft.folderId, [draft.id]).catch(() => {});
      return res;
    },
    'mail.saveDraft': async ({ accountId, message, replaces }) => (await this.provider(accountId)).saveDraft(message, replaces),

    'ai.settings': () => this.aiView(),
    'ai.save': async ({ settings, keys }) => {
      const before = (await this.store.get()).ai;
      for (const id of AI_IDS) {
        const key = keys[id];
        // Same rule as mail passwords: a saved key is never re-pointed at a new address.
        if (key === undefined && (before.providers[id].baseUrl ?? '') !== (settings.providers[id].baseUrl ?? '')) await this.vault.delete(aiKey(id));
        else if (key === '') await this.vault.delete(aiKey(id));
        else if (key) await this.vault.set(aiKey(id), key.trim());
      }
      await this.store.update((c) => {
        c.ai = { active: settings.active, providers: { anthropic: settings.providers.anthropic, openai: settings.providers.openai, gemini: settings.providers.gemini, deepseek: settings.providers.deepseek } };
      });
      return this.aiView();
    },
    'ai.models': async ({ provider, key, baseUrl }) => {
      const saved = (await this.store.get()).ai.providers[provider].baseUrl ?? '';
      const k = key?.trim() || (saved === (baseUrl ?? '') ? await this.vault.get(aiKey(provider)) : null);
      if (!k) throw new MailError('ai_key', 'Enter the API key first');
      return listModels({ provider, key: k, baseUrl: baseUrl || undefined });
    },
    'ai.run': async ({ streamId, task }) => {
      const prompt = buildPrompt(task);
      const ctl = new AbortController();
      this.streams.set(streamId, ctl);
      try {
        const text = await runAi({ ...await this.aiCall(prompt.tier), prompt, signal: ctl.signal, onDelta: (t) => this.emit('ai.delta', { streamId, text: t }) });
        return { text };
      } finally { this.streams.delete(streamId); }
    },
    'ai.cancel': async ({ streamId }) => { this.streams.get(streamId)?.abort(); return null; },
    'ai.triage': async ({ items, lang }) => {
      if (!items.length) return [];
      const batch = items.slice(0, 60);
      const writer = (await this.store.get()).ai.active;
      if (!(await this.vault.get(aiKey(writer))) && (await this.store.get()).decide.active !== 'off') {
        const call = await this.decideCall();
        const out: TriageResult[] = [];
        const queue = [...batch];
        // Independent small requests; a few at a time stays well inside rate limits.
        await Promise.all(Array.from({ length: 6 }, async () => {
          for (let m = queue.shift(); m; m = queue.shift()) {
            const priority = await decidePriority(call, `From: ${m.from}\nSubject: ${m.subject}\n\n${m.preview}`);
            if (priority) out.push({ id: m.id, priority, reason: '' });
          }
        }));
        return out;
      }
      const prompt = triagePrompt(batch, lang);
      const text = await runAi({ ...await this.aiCall('fast'), prompt, signal: AbortSignal.timeout(120_000), onDelta: () => {} });
      const res = parseTriage(text, batch.map((m) => m.id));
      if (!res.length) throw new MailError('ai', 'The model returned an unreadable answer; try again');
      return res;
    },
  };
}

/** Servers match exact words only, so the synonyms become a few searches: first wording, second, third. */
function serverSearches(q: SmartQuery): string[] {
  const quote = (w: string) => `"${w.replace(/"/g, ' ')}"`;
  const out = [0, 1, 2].map((i) => q.groups.map((g) => quote(g[i] ?? g[0]!)).join(' ') || (q.from ? quote(q.from) : ''));
  return [...new Set(out.filter(Boolean))];
}

const brief = (e: unknown) => ((e as Error)?.message ?? String(e)).slice(0, 200);

const bodyText = (m: MessageFull): string => (m.text?.trim() || (m.html ?? '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ')).slice(0, 20_000);

function emailText(m: MessageFull): string {
  const who = (a: { name: string; address: string }) => (a.name ? `${a.name} <${a.address}>` : a.address);
  return `From: ${who(m.from)}\nTo: ${m.to.map(who).join(', ')}\nDate: ${m.date}\nSubject: ${m.subject}\n\n${bodyText(m)}`;
}

const servers = (a: AccountConfig) => JSON.stringify([a.type, a.username, a.imap, a.smtp, a.ews, !!a.allowInvalidCert].map((v) => (v && typeof v === 'object' ? Object.entries(v).filter(([, x]) => x !== undefined).sort() : v ?? null)));

function checkEndpoint(e: ServerEndpoint | undefined, label: string): ServerEndpoint {
  const host = e?.host.trim() ?? '';
  if (!/^[\w.:-]+$/.test(host)) throw new MailError('invalid', `${label}: invalid server name`);
  if (!Number.isInteger(e!.port) || e!.port < 1 || e!.port > 65535) throw new MailError('invalid', `${label}: invalid port`);
  return { host, port: e!.port, security: e!.security };
}

const cleanAliases = (list?: string[]) => { const l = [...new Set((list ?? []).map((x) => x.trim().toLowerCase()).filter(isEmail))]; return l.length ? l : undefined; };

function checkAutomation(a: Automation, accounts: AccountConfig[]): Automation {
  const forwardTo = a.forwardTo.trim();
  if (a.forwardSpam && !isEmail(forwardTo)) throw new MailError('invalid', 'Enter the address that spam is forwarded to');
  // It would come back as spam and be forwarded again.
  if (a.forwardSpam && accounts.flatMap(myAddresses).includes(forwardTo.toLowerCase())) throw new MailError('invalid', 'Spam cannot be forwarded to one of your own accounts here');
  const rules = a.rules.map((r) => ({ id: r.id || randomUUID(), on: r.on, when: r.when.trim().slice(0, 500), reply: r.reply.trim().slice(0, 3000), rewrite: r.rewrite, send: r.send }))
    .filter((r) => r.when || r.reply).slice(0, 20);
  if (a.reply && rules.some((r) => r.on && !(r.when && r.reply))) throw new MailError('invalid', 'Every reply rule needs a situation and a reply');
  return { forwardSpam: a.forwardSpam, forwardTo, reply: a.reply, rules };
}

function checkAccount(a: AccountConfig): AccountConfig {
  const email = a.email.trim();
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(email)) throw new MailError('invalid', 'Invalid email address');
  const base = { ...a, email, username: a.username.trim() || email, name: a.name.trim(), aliases: cleanAliases(a.aliases) };
  if (a.type === 'ews') {
    if (!a.ews?.url.trim()) throw new MailError('invalid', 'Exchange: enter the server address');
    return { ...base, ews: { ...a.ews, url: a.ews.url.trim(), domain: a.ews.domain?.trim() || undefined }, imap: undefined, smtp: undefined };
  }
  return { ...base, imap: checkEndpoint(a.imap, 'IMAP'), smtp: checkEndpoint(a.smtp, 'SMTP'), ews: undefined };
}

export type { Rpc };
