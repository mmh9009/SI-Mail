/** What the app remembers about messages: an index for searching and the owner's own classification. Local only. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recordKey } from '../../shared/search.ts';
import type { MailRecord, MessageSummary, RecordPatch } from '../../shared/types.ts';

/** Messages only seen in a list; classified or tagged ones are never dropped. */
const KEEP_SEEN = 5000;

interface Data { auto: boolean; autoSince?: string; items: Record<string, MailRecord> }

export const organised = (r: MailRecord): boolean => !!(r.decision || r.auto || r.status || r.priority || r.tags.length || r.who || r.note || r.pinnedAt);

const fresh = (accountId: string, m: MessageSummary): MailRecord => ({
  key: recordKey(accountId, m), accountId, folderId: m.folderId, id: m.id, ...(m.messageId ? { messageId: m.messageId } : {}),
  subject: m.subject.slice(0, 300), from: m.from, date: m.date, preview: m.preview.slice(0, 200), answered: m.answered, tags: [], who: '', note: '',
});

export class Records {
  private dir: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dir: string) { this.dir = dir; }

  /** Read from disk each time: every browser or profile runs its own engine over the same file. */
  async read(): Promise<Data> {
    try { return JSON.parse(await readFile(join(this.dir, 'records.json'), 'utf8')) as Data; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return { auto: false, items: {} };
    }
  }

  /** `fn` returns false when nothing changed, so reading mail does not rewrite the file. */
  private change(fn: (d: Data) => boolean | void, keepKey?: string): Promise<Data> {
    const next = this.queue.then(async () => {
      const data = await this.read();
      if (fn(data) === false) return data;
      const seen = Object.values(data.items).filter((r) => !organised(r));
      if (seen.length > KEEP_SEEN) {
        for (const r of seen.filter((r) => r.key !== keepKey).sort((a, b) => a.date.localeCompare(b.date)).slice(0, seen.length - KEEP_SEEN)) delete data.items[r.key];
      }
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = join(this.dir, 'records.json'), tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
      await rename(tmp, file);
      return data;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  /** Indexes listed messages and follows the ones that moved. Returns what is known about them, by message id. */
  async see(accountId: string, list: MessageSummary[], add: boolean): Promise<Record<string, MailRecord>> {
    const out: Record<string, MailRecord> = {};
    await this.change((d) => {
      let changed = false;
      for (const m of list) {
        const key = recordKey(accountId, m), old = d.items[key];
        if (!old && !add) continue;
        const now = fresh(accountId, m);
        const r = old ? { ...old, folderId: now.folderId, id: now.id, subject: now.subject, from: now.from, preview: now.preview || old.preview, answered: m.answered } : now;
        if (!old || JSON.stringify(old) !== JSON.stringify(r)) { d.items[key] = r; changed = true; }
        out[m.id] = r;
      }
      return changed;
    });
    return out;
  }

  async update(accountId: string, m: MessageSummary, patch: RecordPatch): Promise<MailRecord> {
    const key = recordKey(accountId, m);
    const data = await this.change((d) => {
      const r = d.items[key] ?? fresh(accountId, m);
      // null clears a field.
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === '') { if (k === 'who' || k === 'note') r[k] = ''; else delete r[k as 'status']; continue; }
        if (k === 'tags') r.tags = [...new Set((v as string[]).map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
        else if (k === 'who') r.who = String(v).trim().slice(0, 80);
        else if (k === 'note') r.note = String(v).slice(0, 2000);
        else Object.assign(r, { [k]: v });
      }
      d.items[key] = r;
    }, key);
    return data.items[key]!;
  }

  async move(key: string, folderId: string, id: string): Promise<void> {
    await this.change((d) => { const r = d.items[key]; if (!r) return false; r.folderId = folderId; r.id = id; });
  }

  async setAuto(on: boolean): Promise<void> {
    await this.change((d) => { d.auto = on; d.autoSince = on ? d.autoSince ?? new Date().toISOString() : undefined; });
  }

  /**
   * True for exactly one caller, ever: two browsers run two engines over the same mailbox, and a second automatic reply
   * is worse than none. Creating a file that must not exist yet is the one step both cannot win.
   */
  async claim(email: string, m: { messageId?: string; folderId: string; id: string }): Promise<boolean> {
    const dir = join(this.dir, 'handled');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try { await writeFile(join(dir, createHash('sha256').update(recordKey(email.toLowerCase(), m)).digest('hex')), '', { flag: 'wx', mode: 0o600 }); return true; } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
  }

  async forget(accountId: string): Promise<void> {
    await this.change((d) => { for (const r of Object.values(d.items)) if (r.accountId === accountId) delete d.items[r.key]; });
  }
}
