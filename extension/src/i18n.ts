import { defaultColors } from '../../shared/colors.ts';
import type { ColorRule } from '../../shared/types.ts';

export interface Prefs { lang: 'ar' | 'en'; theme: 'auto' | 'light' | 'dark'; remoteImages: boolean; notifications: boolean; sound: boolean; /** Typeface of outgoing mail */ mailFont: 'thmanyah' | 'plex' | 'classic'; rail: boolean; autoUpdate: boolean; /** Id of the account last opened */ account: string; favoriteFolders: Record<string, string[]>; /** Colours of the message list, most important first */ colors: ColorRule[] }
export const prefs: Prefs = { lang: 'ar', theme: 'auto', remoteImages: false, notifications: true, sound: true, mailFont: 'thmanyah', rail: false, autoUpdate: true, account: '', favoriteFolders: {}, colors: defaultColors() };

export async function loadPrefs(): Promise<void> {
  const { prefs: saved } = await chrome.storage.local.get<{ prefs?: Partial<Prefs> }>('prefs');
  Object.assign(prefs, saved);
  applyPrefs();
}
export async function savePrefs(patch: Partial<Prefs>): Promise<void> {
  Object.assign(prefs, patch);
  applyPrefs();
  await chrome.storage.local.set({ prefs: { ...prefs } });
}
function applyPrefs(): void {
  const el = document.documentElement;
  el.lang = prefs.lang;
  el.dir = prefs.lang === 'ar' ? 'rtl' : 'ltr';
  if (prefs.theme === 'auto') delete el.dataset.theme; else el.dataset.theme = prefs.theme;
}

export const isDark = (): boolean => (prefs.theme === 'auto' ? matchMedia('(prefers-color-scheme: dark)').matches : prefs.theme === 'dark');

/** Both languages live at the call site; the app re-renders when the language changes. */
export const t = (ar: string, en: string): string => (prefs.lang === 'ar' ? ar : en);

export const locale = () => (prefs.lang === 'ar' ? 'ar-EG-u-ca-gregory-nu-latn' : 'en-GB');
export function shortDate(iso: string): string {
  const d = new Date(iso), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(locale(), { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString(locale(), d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'numeric', year: 'numeric' });
}
export const longDate = (iso: string) => new Date(iso).toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export const fileSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
