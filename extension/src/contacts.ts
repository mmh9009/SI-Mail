import type { Address } from '../../shared/types.ts';

/** Addresses seen while browsing, for autocomplete. Kept on this device only. */
const MAX = 800;
let book = new Map<string, Address>();

export async function loadContacts(): Promise<void> {
  const { contacts } = await chrome.storage.local.get<{ contacts?: Address[] }>('contacts');
  book = new Map((contacts ?? []).map((a) => [a.address.toLowerCase(), a]));
}
let timer: ReturnType<typeof setTimeout> | undefined;
export function remember(list: Address[]): void {
  for (const a of list) {
    const k = a.address.toLowerCase();
    if (!k || /no-?reply|donotreply|notifications?@/.test(k)) continue;
    const old = book.get(k);
    book.delete(k);
    book.set(k, a.name ? a : old ?? a);
  }
  clearTimeout(timer);
  timer = setTimeout(() => void chrome.storage.local.set({ contacts: [...book.values()].slice(-MAX) }), 1500);
}
export function suggest(q: string): Address[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  return [...book.values()].reverse().filter((a) => `${a.name} ${a.address}`.toLowerCase().includes(s)).slice(0, 6);
}
