/** Mail that arrived since the user last looked: counted by the service worker, shown on the tab, cleared by looking. */
const link = document.querySelector<HTMLLinkElement>('link[rel=icon]')!;
const plain = link.href;

async function draw(n: number): Promise<string> {
  const img = new Image();
  img.src = plain;
  await img.decode();
  const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 32 });
  const c = canvas.getContext('2d')!;
  c.drawImage(img, 0, 0, 32, 32);
  c.beginPath(); c.arc(21, 11, 11, 0, 7);
  c.fillStyle = '#d92d20'; c.fill();
  c.fillStyle = '#fff'; c.font = `bold ${n > 9 ? 14 : 18}px system-ui,sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(n > 9 ? '9+' : String(n), 21, 12);
  return canvas.toDataURL();
}

let shown = 0;
async function show(n: number): Promise<void> {
  shown = n;
  document.title = n ? `(${n}) SI-Mail` : 'SI-Mail';
  const icon = n ? await draw(n).catch(() => plain) : plain;
  if (shown === n) link.href = icon;
}
function look(): void {
  if (shown && !document.hidden && document.hasFocus()) void chrome.storage.local.set({ fresh: 0 });
}

export async function watchFresh(): Promise<void> {
  chrome.storage.onChanged.addListener((c) => { if (c.fresh) void show(Number(c.fresh.newValue) || 0).then(look); });
  window.addEventListener('focus', look);
  document.addEventListener('visibilitychange', look);
  await show((await chrome.storage.local.get<{ fresh?: number }>('fresh')).fresh ?? 0);
  look();
}
