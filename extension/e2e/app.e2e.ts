/** Drives the built extension in Chromium with the real native host, against mock mail and AI servers. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { simpleParser } from 'mailparser';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { makeRelease, newKey, startDecide, startOAuth, startUpdates } from '../../engine/test/helpers/cloud.ts';
import { startFakeAi } from '../../engine/test/helpers/fake-ai.ts';
import { ARABIC, mime, PASS, startImap, startSmtp, USER } from '../../engine/test/helpers/servers.ts';

const shots = process.env.SHOTS;
let dir: string, ctx: BrowserContext, page: Page, url: string;
let imap: Awaited<ReturnType<typeof startImap>>, smtp: Awaited<ReturnType<typeof startSmtp>>, ai: Awaited<ReturnType<typeof startFakeAi>>;
/** Counts what really reaches a server; the browser also reports requests that CSP stopped before they left. */
const hits: string[] = [];
const tracker = http.createServer((q, r) => { hits.push(q.url!); r.end(); });
const problems: string[] = [];
/** What the stand-in model answers when asked for appointments */
let found = '[]';
const TOKEN = 'access-token';
const signer = newKey();
let oauth: Awaited<ReturnType<typeof startOAuth>>, decide: Awaited<ReturnType<typeof startDecide>>, updates: Awaited<ReturnType<typeof startUpdates>>, tokenSmtp: Awaited<ReturnType<typeof startSmtp>>;
const shot = async (name: string) => { if (shots) { await mkdir(shots, { recursive: true }); await page.screenshot({ path: join(shots, `${name}.png`) }); } };

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'simail-e2e-'));
  await new Promise<void>((r) => tracker.listen(0, '127.0.0.1', r));
  const spy = `http://127.0.0.1:${(tracker.address() as AddressInfo).port}`;
  const trap = `<style>@import "${spy}/import.css"; p{background:url(${spy}/css.gif)}</style><p background="${spy}/attr.gif">خصومات <img src="${spy}/img.gif" srcset="${spy}/set.gif 2x"></p><link rel=prefetch href="${spy}/link"><iframe src="${spy}/frame"></iframe><form action="${spy}/form"><input></form>`;
  [imap, smtp, ai] = await Promise.all([
    startImap([{ raw: mime({ from: 'Offers <news@shop.test>', subject: 'خصومات نهاية العام', date: 'Tue, 22 Dec 2026 07:00:00 +0300' }, trap, 'text/html; charset=utf-8') }], ['UIDPLUS', 'MOVE', 'XOAUTH2', 'SASL-IR'], TOKEN),
    startSmtp(),
    startFakeAi((p) => (p.includes('every meeting, appointment or deadline') ? found : p.includes('<inbox>') ? '[{"n":1,"priority":"low","reason":"إعلان"},{"n":2,"priority":"urgent","reason":"تقرير مطلوب قبل الخميس"},{"n":3,"priority":"action","reason":"تأكيد موعد الزيارات"}]'
      : p.includes('<email_thread>') ? 'Dear Sarah,\n\nWe can start next Sunday with 8 patients.\n\nBest regards,' : '- المرسل يطلب تأكيد بدء الزيارات المنزلية لـ 12 مريضًا.\n- الإجراء المطلوب: الرد بالتأكيد.')),
  ]);
  [oauth, updates, tokenSmtp, decide] = await Promise.all([startOAuth(USER, TOKEN), startUpdates(), startSmtp(TOKEN), startDecide((name, email) => {
    const claims = email.includes('المطالبات');
    return ({ priority: claims ? 'urgent' : 'action', topic: claims ? 'claims' : 'patients', next: claims ? 'task' : 'reply', reply: 0.9, deadline: claims ? 0.95 : 0.1, phishing: 0.02, sensitive: 0.1, label_0: claims ? 0.9 : 0.1 } as Record<string, string | number>)[name] ?? 0;
  })]);
  updates.site.manifest = { version: '0.0.1' };
  await writeFile(join(dir, 'config.json'), JSON.stringify({
    updateUrl: `${updates.url}/update.json`, updatePublicKey: signer.publicKey, decideUrl: decide.url,
    oauth: { microsoft: { clientId: '' }, google: { clientId: 'g', endpoints: { authUrl: `${oauth.url}/auth`, tokenUrl: `${oauth.url}/token`, imap: { host: '127.0.0.1', port: imap.port, security: 'none' }, smtp: { host: '127.0.0.1', port: tokenSmtp.port, security: 'none' } } } },
  }));
  const profile = join(dir, 'profile');
  execFileSync(process.execPath, ['scripts/install-host.mjs'], { env: { ...process.env, SI_MAIL_INSTALL_DIR: join(dir, 'app'), SI_MAIL_MANIFEST_DIR: join(profile, 'NativeMessagingHosts') } });
  const ext = join(dir, 'app/extension');
  ctx = await chromium.launchPersistentContext(profile, {
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: 'chromium' }), headless: true, reducedMotion: 'reduce', viewport: { width: 1360, height: 860 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    env: { ...process.env, SI_MAIL_DATA_DIR: join(dir, 'data'), SI_MAIL_TEST_VAULT: 'memory', SI_MAIL_TEST_CONFIG: join(dir, 'config.json') } as Record<string, string>,
  });
  ctx.setDefaultTimeout(8000);
  url = `chrome-extension://${JSON.parse(await readFile('extension/id.json', 'utf8')).extensionId}/app.html`;
  // As on a user's machine: Chrome keeps unpacked extensions enabled across reloads only in developer mode.
  const setup = await ctx.newPage();
  await setup.goto('chrome://extensions');
  await setup.evaluate(() => (chrome as any).developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  await setup.close();
  page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('dialog', (d) => void d.accept());
  await page.goto(url);
  // Adding the extension opens the app by itself; keep only the tab the tests drive.
  for (const p of ctx.pages()) if (p !== page && p.url().startsWith('chrome-extension:')) await p.close();
});
after(async () => { await ctx?.close(); imap.imap.close(); smtp.smtp.close(); tokenSmtp.smtp.close(); for (const x of [ai, oauth, decide, updates]) x.server.close(); tracker.close(); await rm(dir, { recursive: true, force: true }); });

const button = (name: string | RegExp, scope = '') => page.locator(scope || 'body').getByRole('button', { name, exact: typeof name === 'string' });

test('add an IMAP account and see the inbox', async () => {
  await page.getByRole('radio', { name: 'IMAP / SMTP' }).click();
  await page.getByLabel('الاسم الظاهر للمستلمين').fill('منى');
  await page.getByLabel('البريد الإلكتروني').fill(USER);
  await page.getByLabel('كلمة المرور').fill('wrong');
  for (const [name, port] of [['الوارد (IMAP)', imap.port], ['الصادر (SMTP)', smtp.port]] as const) {
    const box = page.locator('.server').filter({ hasText: name });
    await box.locator('input').first().fill('127.0.0.1');
    await box.locator('select').selectOption('none');
    await box.locator('input').nth(1).fill(String(port));
  }
  await page.getByLabel('التوقيع').fill('منى أحمد\nشركة المثال');
  await shot('1-account');
  await button('اختبار وحفظ').click();
  await page.getByText(/اسم المستخدم أو كلمة المرور غير صحيحة/).waitFor();
  await page.getByLabel('كلمة المرور').fill(PASS);
  await button('اختبار وحفظ').click();
  await button('رجوع للبريد').click();
  await page.locator('.msg').nth(2).waitFor();
  assert.equal(await page.locator('.msg').count(), 3);
});

test('configure AI from the settings screen', async () => {
  await button('الإعدادات').click();
  await button('الذكاء الاصطناعي').click();
  await page.getByText('متقدم').click();
  await page.getByLabel(/عنوان API/).fill(ai.url);
  await page.getByLabel(/^مفتاح Claude/).fill('good-key');
  await button('فحص المفتاح').click();
  await page.getByText(/المفتاح يعمل/).waitFor();
  await button('حفظ').click();
  await page.getByText('حُفظت الإعدادات').waitFor();
  await shot('2-ai');
  await button('رجوع للبريد').click();
});

test('prioritise the inbox', async () => {
  await page.locator('.msg').nth(2).waitFor();
  await button(/ترتيب الرسائل|رتّب بالأهمية/).click();
  await page.locator('.tag.urgent').waitFor();
  assert.match(await page.locator('.msg').first().innerText(), /المطالبات المرفوضة/);
  await shot('3-triage');
  await button(/إلغاء الترتيب/).click();
  await page.locator('.group', { hasText: 'أقدم' }).or(page.locator('.group')).first().waitFor();
  await shot('3b-home');
});

test('pin a message and favorite a folder, reload, and undo both', async () => {
  const first = page.locator('.msg').first();
  const older = page.locator('.msg', { hasText: 'Updated price list' });
  const pin = older.getByRole('button', { name: 'تثبيت أعلى القائمة' });
  await pin.hover();
  await page.locator('.tooltip', { hasText: 'تثبيت أعلى القائمة' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.tooltip').waitFor({ state: 'detached' });
  await older.locator('.msg-main').focus();
  await page.keyboard.press('Tab');
  await page.locator('.tooltip', { hasText: 'تثبيت أعلى القائمة' }).waitFor();
  await pin.click();
  await page.locator('.group.pinned').waitFor();
  assert.match(await first.innerText(), /Updated price list/);
  await button('إضافة إلى المفضلة (الوارد)').click();
  const favorites = page.getByRole('region', { name: 'المجلدات المفضلة' });
  await favorites.getByRole('button', { name: 'الوارد', exact: true }).waitFor();
  await page.reload({ waitUntil: 'commit' });
  await page.locator('.group.pinned').waitFor({ timeout: 30_000 });
  assert.match(await first.innerText(), /Updated price list/);
  await favorites.getByRole('button', { name: 'إزالة من المفضلة (الوارد)' }).click();
  await favorites.waitFor({ state: 'detached' });
  await older.locator('.msg-main').click();
  await button('إلغاء التثبيت', '.toolbar').click();
  await page.locator('.group.pinned').waitFor({ state: 'detached' });
  assert.doesNotMatch(await first.innerText(), /Updated price list/);
  await button('إغلاق الرسالة', '.toolbar').click();
});

test('open a hostile HTML message safely, summarise it', async () => {
  await page.locator('.msg', { hasText: 'Updated price list' }).locator('.msg-main').click();
  const body = page.frameLocator('iframe.mail-body');
  await body.getByText('home visits').waitFor();
  assert.equal(await body.locator('script').count(), 0);
  assert.deepEqual(await body.locator('table').evaluate((t) => [t.getAttribute('dir'), t.getAttribute('width'), t.hasAttribute('onclick')]), ['rtl', '600', false]);
  assert.equal(await body.getByText('bad').getAttribute('href'), null);
  await body.locator('img[src^="data:image/png"]').waitFor({ state: 'attached' });
  await page.getByText('حُجبت الصور الخارجية').waitFor();
  await button('لخّص').click();
  await page.locator('.ai-out').getByText('الإجراء المطلوب').waitFor();
  await shot('4-reader');
});

test('preview PDFs, images and text without creating downloads', async () => {
  const attachments = page.locator('.reader .paper .files');
  const openFile = (name: string) => attachments.getByRole('button', { name: new RegExp(name.replace('.', '\\.')) }).click();
  const preview = page.getByRole('dialog');
  const downloads: string[] = [];
  const downloaded = (file: { suggestedFilename(): string }) => downloads.push(file.suggestedFilename());
  page.on('download', downloaded);
  try {
    await openFile('prices.pdf');
    const first = preview.getByRole('img', { name: 'الصفحة 1 من 2' });
    await first.waitFor({ timeout: 30_000 });
    const pixel = () => preview.locator('canvas').evaluate((canvas: HTMLCanvasElement) =>
      Array.from(canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data));
    assert.deepEqual(await pixel(), [255, 0, 0, 255]);
    await preview.getByRole('button', { name: 'التالي' }).click();
    await preview.getByRole('img', { name: 'الصفحة 2 من 2' }).waitFor();
    assert.deepEqual(await pixel(), [0, 0, 255, 255]);
    await shot('4b-pdf-preview');
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    await openFile('photo.png');
    const image = preview.getByRole('img', { name: 'photo.png' });
    await image.waitFor();
    assert.equal(await image.evaluate(async (el: HTMLImageElement) => { await el.decode(); return el.naturalWidth; }), 1);
    await preview.getByRole('button', { name: 'إغلاق المعاينة' }).click();
    await openFile('details.html');
    await preview.locator('pre').getByText('<strong>معاينة كنص</strong>').waitFor();
    assert.equal(await preview.locator('pre strong').count(), 0);
    assert.deepEqual(downloads, []);
    const [file] = await Promise.all([page.waitForEvent('download'), preview.getByRole('button', { name: 'تنزيل', exact: true }).click()]);
    assert.equal(file.suggestedFilename(), 'details.html');
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
  } finally { page.off('download', downloaded); }
});

test('trackers get nothing until the user asks for images, in the reader and in the composer', async () => {
  await page.locator('.msg', { hasText: 'خصومات' }).locator('.msg-main').click();
  await page.frameLocator('iframe.mail-body').getByText('خصومات').waitFor();
  await button('إعادة توجيه').click();
  await page.locator('.quoted iframe').waitFor();
  await page.waitForTimeout(500);
  await button('إغلاق', '.composer').click();
  assert.deepEqual(hits, []);
  await button('عرض الصور').click();
  await page.waitForTimeout(500);
  assert.ok(hits.some((h) => /img|set/.test(h)), 'images load after consent');
  assert.ok(!hits.some((h) => /import|link|frame|form/.test(h)), hits.join());
  await page.locator('.msg', { hasText: 'Updated price list' }).locator('.msg-main').click();
  await page.frameLocator('iframe.mail-body').getByText('home visits').waitFor();
});

test('AI drafts a reply, the user sends it, the original is marked answered', async () => {
  await page.locator('#quick-notes').fill('قولها تمام نبدأ الأحد على ٨ مرضى');
  await button('جهّز الرد').click();
  await page.locator('.editor').getByText('Best regards,').waitFor();
  await shot('5-composer');
  assert.match(await page.locator('.editor').innerText(), /Best regards,[\s\S]*منى أحمد/);
  assert.match(ai.seen.at(-1)!.body.messages[0].content, /home visits[\s\S]*قولها تمام/);
  const unsent = smtp.received.length;
  await button('إرسال', '.composer').click();
  await page.locator('.undo-send').waitFor();
  await shot('5b-undo');
  await button('تراجع', '.undo-send').click();
  await page.locator('.undo-send').waitFor({ state: 'detached' });
  assert.match(await page.locator('.editor').innerText(), /Best regards,/, 'the message comes back as it was');
  await page.waitForTimeout(11_000);
  assert.equal(smtp.received.length, unsent, 'taken back means never sent');
  await button('إرسال', '.composer').click();
  await page.locator('.composer').waitFor({ state: 'detached', timeout: 20_000 });
  const m = smtp.received.at(-1)!;
  assert.deepEqual(m.to, ['sarah@partner.test']);
  assert.match(m.raw, /In-Reply-To: <rich-1@partner\.test>/);
  assert.match(m.raw, /Content-I[dD]: <logo@x>/);
  assert.doesNotMatch(m.raw, /data-si-src|<script/);
  await page.locator('.msg', { hasText: 'Updated price list' }).locator('.lucide-reply').waitFor();
});

test('sending: typed addresses count, partial ones block, repeated shortcuts send once', async () => {
  const before = smtp.received.length;
  await button('رسالة جديدة').click();
  const c = page.locator('.composer');
  await c.getByLabel('إلى', { exact: true }).fill('arah@partner.test'); // part of a known contact's address
  await page.keyboard.press('Enter');
  await c.getByRole('button', { name: 'نسخة / مخفية' }).click();
  await c.getByLabel('الموضوع').fill('مرة واحدة');
  await c.getByLabel('نسخة', { exact: true }).fill('sar');
  await button('إرسال', '.composer').click();
  await page.getByText(/غير مكتمل/).waitFor();
  await c.getByLabel('نسخة', { exact: true }).fill('cc@b.test');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Enter');
  await c.waitFor({ state: 'detached', timeout: 20_000 });
  await page.waitForTimeout(300);
  assert.equal(smtp.received.length, before + 1);
  assert.deepEqual(smtp.received.at(-1)!.to, ['arah@partner.test', 'cc@b.test']);
});

test('a hostile paste cannot load anything', async () => {
  const before = hits.length;
  const spy = `http://127.0.0.1:${(tracker.address() as AddressInfo).port}`;
  await button('رسالة جديدة').click();
  await page.locator('.editor').click();
  await page.evaluate((u) => {
    const d = new DataTransfer();
    d.setData('text/html', `<p style="color:red;background:u\\72l(${u}/a)">x<img src="${u}/b"><span style="--a:u\\72l(${u}/c);background:var(--a)">y</span></p>`);
    document.querySelector('.editor')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
  }, spy);
  await page.locator('.editor img').waitFor({ state: 'attached' });
  await button('حفظ كمسودة', '.composer').click();
  await page.getByText('حُفظت المسودة').waitFor();
  assert.equal(hits.length, before);
  await button('إغلاق', '.composer').click();
});

test('drafts: save, reopen with content, forward keeps attachments', async () => {
  await button('رسالة جديدة').click();
  await page.locator('.composer').getByLabel('إلى', { exact: true }).fill('a@b.test,');
  await page.locator('.composer').getByLabel('الموضوع').fill('مسودة تجربة');
  await page.locator('.editor').click();
  await page.keyboard.type('نص المسودة');
  await button('إغلاق', '.composer').click();
  await button('حفظ', '.ask').click();
  await page.locator('.composer').waitFor({ state: 'detached' });
  await page.locator('.sidebar .nav', { hasText: 'المسودات' }).click();
  await page.locator('.msg', { hasText: 'مسودة تجربة' }).locator('.msg-main').click();
  await page.locator('.editor').getByText('نص المسودة').waitFor();
  await button('إغلاق', '.composer').click();

  await page.locator('.sidebar .nav', { hasText: 'الوارد' }).click();
  await page.locator('.msg', { hasText: 'Updated price list' }).locator('.msg-main').click();
  await button('إعادة توجيه').click();
  await page.locator('.composer .chip', { hasText: 'prices.pdf' }).waitFor();
  await button('إغلاق', '.composer').click();
});

test('new mail appears by itself; delete moves it to trash; UI works in English', async () => {
  imap.imap.appendMessage('INBOX', [], false, ARABIC);
  await page.locator('.msg').nth(3).waitFor();
  await page.locator('.msg').first().locator('.msg-main').click();
  await button('حذف', '.reader').click();
  await page.getByText('نُقلت إلى المحذوفات').waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.msg').length === 3);
  await button('رسالة جديدة').click();
  await page.locator('.editor').click();
  await page.keyboard.type('لا تضيع');
  await button('الإعدادات').click();
  await page.getByLabel('المظهر').selectOption('dark');
  await page.getByLabel('اللغة').selectOption('en');
  await button('Back to mail').click();
  assert.match(await page.locator('.editor').innerText(), /لا تضيع/);
  await button('Close', '.composer').click();
  await button('Discard').click();
  assert.equal(await page.evaluate(() => document.documentElement.dir), 'ltr');
  await page.locator('.msg', { hasText: 'Updated price list' }).locator('.msg-main').click();
  await page.frameLocator('iframe.mail-body').getByText('home visits').waitFor();
  await shot('6-english-dark');
  await page.keyboard.press('Control+K');
  await page.getByRole('combobox', { name: 'Command or search' }).fill('home care');
  await shot('8-palette');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Home Care' }).waitFor();
  await button('Collapse sidebar').click();
  await shot('9-rail-empty');
  await button('Inbox', '.sidebar').click();
  await page.setViewportSize({ width: 420, height: 800 });
  await shot('7-narrow');
  assert.deepEqual(problems, []);
});

test('decision model: classifies on open, suggests a step, labels the list', async () => {
  await page.evaluate(() => chrome.storage.local.get('prefs').then(({ prefs }) => chrome.storage.local.set({ prefs: { ...(prefs as object), lang: 'ar', theme: 'light', rail: false } })));
  await page.setViewportSize({ width: 1360, height: 860 });
  await page.reload();
  await page.locator('.msg').first().waitFor();
  await button('الإعدادات').click();
  await button('التصنيف الفوري').click();
  await page.getByRole('radio', { name: 'Jev (TypeSafe)' }).click();
  await page.getByLabel(/^مفتاح Jev/).fill('good-key');
  await button('إضافة تصنيف').click();
  await page.getByLabel('اسم التصنيف').fill('مطالبات بوبا');
  await page.getByLabel('متى ينطبق').fill('رسائل المطالبات المرفوضة');
  await button('حفظ واختبار').click();
  await page.getByText('الموديل يعمل').waitFor();
  await shot('10-decide-settings');
  await button('رجوع للبريد').click();
  await page.locator('.msg').filter({ hasText: 'المطالبات المرفوضة' }).locator('.msg-main').click();
  const card = page.locator('.decide');
  await card.locator('.tag.urgent').waitFor();
  assert.match(await card.innerText(), /مطالبات تأمين[\s\S]*موعد نهائي[\s\S]*مطالبات بوبا/);
  await page.locator('.msg .marks').getByText('مطالبات بوبا').waitFor();
  await shot('11-decision');
  await button('استخرج المهام').click();
  await page.locator('.ai-out').waitFor();
  const sent = decide.seen.length;
  await page.reload();
  await page.locator('.msg .marks').getByText('مطالبات بوبا').waitFor();
  assert.equal(decide.seen.length, sent, 'a known verdict is not paid for twice');
});

test('organiser: marks on a message are found again, without asking the model', async () => {
  await page.locator('.msg').filter({ hasText: 'المطالبات المرفوضة' }).locator('.msg-main').click();
  const bar = page.locator('.tagbar');
  await bar.getByRole('button', { name: 'شغال عليه' }).click();
  await bar.getByLabel('علامة جديدة').fill('متابعة مهمة');
  await page.keyboard.press('Enter');
  await bar.getByLabel('أتابعها مع').fill('سارة');
  await page.keyboard.press('Enter');
  await page.locator('.msg .marks').getByText('متابعة مهمة').waitFor();
  await shot('18-tagbar');
  const sent = decide.seen.length;
  await page.locator('.sidebar .organize').click();
  const org = page.locator('.organizer');
  await org.locator('.found').first().waitFor();
  await org.locator('.facets').getByRole('button', { name: /شغال عليه/ }).click();
  assert.equal(await org.locator('.found').count(), 1);
  await org.getByLabel('بحث ذكي').fill('مطالبات مرفوضه');
  assert.equal(await org.locator('.found').count(), 1, 'another spelling of the same words');
  await shot('19-organizer');
  assert.equal(decide.seen.length, sent);
  await org.locator('.found').click();
  await page.locator('.tagbar [aria-pressed=true]').getByText('شغال عليه').waitFor();
});

test('calendar: an appointment found in a message is kept, reminded of, and leads back to the message', async () => {
  const day = new Date(); day.setMinutes(day.getMinutes() + 5);
  const local = (d: Date) => new Date(+d - d.getTimezoneOffset() * 60_000).toISOString();
  found = JSON.stringify([{ title: 'اجتماع المطالبات', day: local(day).slice(0, 10), time: local(day).slice(11, 16), place: 'قاعة 2' }]);
  await page.locator('.msg').filter({ hasText: 'المطالبات المرفوضة' }).locator('.msg-main').click();
  await page.locator('.decide').getByRole('button', { name: 'أضف للتقويم' }).click();
  const form = page.locator('.event-editor');
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('.event-editor input')?.value === 'اجتماع المطالبات');
  assert.equal(await form.getByLabel('المكان أو الرابط').inputValue(), 'قاعة 2');
  await shot('24-event');
  await button('حفظ', '.event-editor').click();
  await form.waitFor({ state: 'detached' });

  // It starts in five minutes and the reminder is fifteen before, so it is due now.
  const worker = ctx.serviceWorkers()[0]!;
  const shown = () => worker.evaluate(async () => Object.keys(await chrome.notifications.getAll()).filter((k) => k.startsWith('event-')));
  for (let i = 0; i < 100 && !(await shown()).length; i++) await page.waitForTimeout(200);
  assert.equal((await shown()).length, 1);

  await page.locator('.sidebar').getByRole('button', { name: /التقويم/ }).click();
  const cal = page.locator('.calendar');
  await cal.locator('.cell.today .bit').getByText('اجتماع المطالبات').waitFor();
  await button('موعد جديد', '.calendar').click();
  await form.getByLabel('العنوان').fill('جرد شهري');
  await form.getByLabel('طوال اليوم').check();
  await form.getByLabel('التكرار').selectOption('week');
  await button('حفظ', '.event-editor').click();
  await cal.locator('.bit.all').first().waitFor();
  await shot('25-calendar');
  await cal.locator('aside .event-row').filter({ hasText: 'جرد شهري' }).first().click();
  await button('حذف', '.event-editor').click();
  await cal.locator('.bit.all').first().waitFor({ state: 'detached' });
  await cal.getByRole('button', { name: 'افتح الرسالة' }).click();
  await page.locator('.decide').waitFor();
  assert.match(await page.locator('.reader').innerText(), /المطالبات المرفوضة/);
});

test('colours: the list is tinted by who the mail is addressed to, and can be filtered by it', async () => {
  await page.locator('.msg').first().waitFor();
  await page.locator('.hue-bar button').first().waitFor();
  await shot('26-colours');
  const all = await page.locator('.msg').count();
  const mine = page.locator('.hue-bar button').first();
  await mine.click();
  assert.equal(await mine.getAttribute('aria-pressed'), 'true');
  assert.ok(await page.locator('.msg').count() <= all);
  await mine.click();
  assert.equal(await page.locator('.msg').count(), all);
  await button('الإعدادات').click();
  await button('ألوان القائمة').click();
  await shot('27-colour-settings');
  await button('التصنيف الفوري').click();
  await page.getByLabel(/حوّل البريد المزعج تلقائيًا/).check();
  await page.getByLabel(/حوّل المزعج إلى/).fill('security@example.test');
  await button('حفظ واختبار').click();
  await page.getByText('الموديل يعمل').waitFor();
  await page.locator('.automation').scrollIntoViewIfNeeded();
  await shot('28-automation');
  await page.getByLabel(/حوّل البريد المزعج تلقائيًا/).uncheck();
  await page.getByText('الموديل يعمل').waitFor({ state: 'detached' });
  await button('حفظ واختبار').click();
  await page.getByText('الموديل يعمل').waitFor();
  await button('رجوع للبريد').click();
});

test('conversation: a reply shows the original with its files, and the original can be answered', async () => {
  await button('المرسل', '.sidebar').click();
  await page.locator('.msg').filter({ hasText: 'Updated price list' }).first().locator('.msg-main').click();
  const older = page.locator('.convo-item').first();
  await older.locator('.files').getByText('prices.pdf').waitFor();
  await older.locator('.convo-head').click();
  await older.frameLocator('iframe.mail-body').getByText('home visits').waitFor();
  await shot('20-conversation');
  // Tests run with motion off, which hides a stray animation: look with it on.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  assert.equal(await older.evaluate((e) => getComputedStyle(e).animationName), 'none', 'the card stays still');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await older.getByRole('button', { name: 'رد', exact: true }).click();
  await page.locator('.composer').getByText('sarah@partner.test').or(page.locator('.composer .chip[title="sarah@partner.test"]')).first().waitFor();
  await button('إغلاق', '.composer').click();
  await button('الوارد', '.sidebar').click();
  // From the original, my own reply is in sight and says whom it went to.
  await page.locator('.msg').filter({ hasText: 'Updated price list' }).locator('.msg-main').click();
  await page.locator('.reply-status .done').filter({ hasText: 'رددت على Sarah Al-Qahtani' }).waitFor();
  await page.locator('.convo-item.mine').getByText(/ردّك إلى/).waitFor();
  await shot('21-replied');
});

test('sign in with Google on the provider page; Hotmail explains what is missing', async () => {
  await button('الإعدادات').click();
  await button('الحسابات').click();
  await button('إضافة حساب').click();
  await page.getByRole('radio', { name: 'Hotmail / Outlook' }).click();
  await page.getByText(/تسجيل التطبيق عند Microsoft/).waitFor();
  assert.equal(await button(/بحساب Microsoft/).isDisabled(), true);
  await page.getByRole('radio', { name: 'Gmail' }).click();
  await shot('12-google');
  await page.getByLabel('الاسم الظاهر للمستلمين').fill('منى');
  await button(/بحساب Google/).click();
  await page.getByText(/Google · /).waitFor();
  assert.equal(await page.locator('.card.row').count(), 2);
  await button('رجوع للبريد').click();
});

test('switch between accounts by letter; the open one stays open', async () => {
  const tabs = page.locator('.accounts button');
  const pressed = async (n: number) => page.locator(`.accounts button:nth-child(${n})[aria-pressed=true]`).waitFor();
  assert.equal(await tabs.count(), 2);
  assert.equal(new Set(await tabs.locator('span').allInnerTexts()).size, 2, 'each account has its own letters');
  assert.match((await tabs.nth(1).getAttribute('aria-label'))!, /@/);
  await pressed(1);
  assert.equal(await page.locator('.sidebar h3').count(), 1, 'only the open account shows its folders');
  await page.locator('.sidebar .nav', { hasText: 'المسودات' }).click();
  await tabs.nth(1).click();
  await pressed(2);
  await page.locator('.sidebar .nav.on', { hasText: 'الوارد' }).waitFor();
  await page.locator('.msg').first().waitFor();
  // New mail counts on every account, not only on the open one.
  imap.imap.appendMessage('INBOX', [], false, ARABIC);
  for (const n of [0, 1]) await tabs.nth(n).locator('b').filter({ hasText: /^1$/ }).waitFor();
  assert.match((await tabs.nth(0).getAttribute('aria-label'))!, /غير المقروء: 1/);
  await page.locator('.toast').waitFor({ state: 'detached' });
  await shot('12b-accounts');
  await button('طي القائمة').click();
  await page.locator('.sidebar.rail').waitFor();
  await shot('12c-accounts-rail');
  await button('توسيع القائمة').click();
  await page.reload();
  await pressed(2);
  await page.locator('.msg').first().waitFor();
  await tabs.nth(0).click();
  await page.locator('.sidebar .nav', { hasText: 'المسودات' }).click();
  await page.keyboard.press('Alt+Digit2');
  await pressed(2);
  await page.keyboard.press('Alt+Digit1');
  await pressed(1);
  await page.locator('.sidebar .nav.on', { hasText: 'المسودات' }).waitFor();
  await page.locator('.sidebar .nav', { hasText: 'الوارد' }).click();
});

test('mail typed in Arabic and English reaches the recipient with a good font and the right direction', async () => {
  await button('رسالة جديدة').click();
  const c = page.locator('.composer');
  await c.getByLabel('إلى', { exact: true }).fill('font@partner.test');
  await page.keyboard.press('Enter');
  await c.getByLabel('الموضوع').fill('خط');
  await c.locator('.editor').click({ position: { x: 200, y: 12 } });
  await page.keyboard.type('مرحبا بكم في مشروع SI-Mail');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Hello from SI-Mail');
  await shot('17-font');
  await button('إرسال', '.composer').click();
  await c.waitFor({ state: 'detached', timeout: 20_000 });
  const raw = [...smtp.received, ...tokenSmtp.received].find((m) => m.to.includes('font@partner.test'))!.raw;
  const { html } = await simpleParser(raw);
  if (shots) await writeFile(join(shots, 'sent.html'), html as string);
  assert.match(html as string, /font-family:\s*'thmanyah sans','IBM Plex Sans Arabic'/);
  assert.match(html as string, /<div[^>]* dir="rtl"[^>]*>مرحبا/);
  assert.match(html as string, /<div[^>]* dir="ltr"[^>]*>Hello/);
});

test('new mail plays a sound and marks the toolbar button and the tab in red until the user looks', async () => {
  const worker = ctx.serviceWorkers()[0]!;
  const badge = () => worker.evaluate(() => chrome.action.getBadgeText({}));
  // Playwright reports every page as focused, so another tab in front has to be spelled out.
  const other = await ctx.newPage();
  await other.bringToFront();
  await page.evaluate(() => { document.hasFocus = () => false; });
  await worker.evaluate(() => { (globalThis as any).heard = new Promise((r) => chrome.runtime.onMessage.addListener((m) => { if (m.chimed) r(m.chimed); })); });
  imap.imap.appendMessage('INBOX', [], false, ARABIC);
  assert.equal(await worker.evaluate(() => (globalThis as any).heard), 'running', 'the audio device really played');
  await page.waitForFunction(() => /^\(2\)/.test(document.title)); // both accounts read the same test mailbox
  assert.equal(await badge(), '2');
  await page.waitForFunction(() => document.querySelector<HTMLLinkElement>('link[rel=icon]')!.href.startsWith('data:'));
  if (shots) await writeFile(join(shots, 'favicon.png'), Buffer.from((await page.evaluate(() => document.querySelector<HTMLLinkElement>('link[rel=icon]')!.href)).split(',')[1]!, 'base64'));
  await other.close();
  await page.bringToFront();
  await page.evaluate(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')); });
  await page.waitForFunction(() => document.title === 'SI-Mail');
  assert.equal(await badge(), '');
});

test('updates: a notice can wait, a required one blocks, installing brings the app back', async () => {
  const built: Record<string, Buffer> = { 'engine/engine.mjs': await readFile('dist/engine/engine.mjs') };
  for (const e of await readdir('dist/extension', { recursive: true, withFileTypes: true })) {
    if (e.isFile()) { const p = join(e.parentPath, e.name); built[`extension/${p.slice('dist/extension/'.length)}`] = await readFile(p); }
  }
  const manifest = JSON.parse(built['extension/manifest.json']!.toString()) as { version: string };
  const publish = async (version: string, mandatory: boolean) => {
    const engine = built['engine/engine.mjs']!.toString().replace(`version: "${manifest.version}"`, `version: "${version}"`);
    assert.ok(engine.includes(`version: "${version}"`));
    const r = makeRelease(version, { ...built, 'engine/engine.mjs': engine, 'extension/manifest.json': JSON.stringify({ ...manifest, version }) }, signer.key);
    updates.site.data = r.data;
    updates.site.manifest = { version, mandatory, notes: { ar: ['دعم حسابات Google'] }, package: r.package };
  };
  // What an automatic update opens afterwards: the same folder and message.
  await page.locator('.msg', { hasText: 'Updated price list' }).locator('.msg-main').click();
  await page.locator('.reader').getByText('Updated price list').first().waitFor();
  await page.goto('about:blank');
  await page.goto(`${url}#resume`);
  await page.locator('.reader').getByText('Updated price list').first().waitFor();
  assert.equal(page.url(), url);
  const autoUpdate = (on: boolean) => page.evaluate((v) => chrome.storage.local.get('prefs').then(({ prefs }) => chrome.storage.local.set({ prefs: { ...(prefs as object), autoUpdate: v } })), on);
  await autoUpdate(false);
  await publish('9.9.9', false);
  await page.reload();
  await page.locator('.update-bar').getByText('دعم حسابات Google').waitFor();
  await shot('13-update-notice');
  await button('لاحقًا').click();
  assert.equal(await page.locator('.update-bar').count(), 0);

  await publish('9.9.9', true);
  await page.reload();
  await page.getByRole('heading', { name: 'تحديث مطلوب' }).waitFor();
  assert.equal(await page.locator('.sidebar').count(), 0);
  await shot('14-update-required');
  const back = ctx.waitForEvent('page', { timeout: 20_000 });
  await autoUpdate(true);
  await button('حدّث الآن').click();
  page = await back;
  await page.waitForLoadState();
  assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '9.9.9');
  await page.locator('.update-bar').getByText('تم التحديث إلى 9.9.9').waitFor();
  await shot('15-updated');

  // From here on nobody presses anything: the next version arrives by itself, but not while a message is being written.
  await publish('9.9.10', false);
  await button('رسالة جديدة').click();
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { get: () => true }); });
  await page.clock.install();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await new Promise((r) => setTimeout(r, 6500)); // the engine looks for updates 5 s after it starts
  await page.clock.fastForward(61_000);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '9.9.9');
  const auto = ctx.waitForEvent('page', { timeout: 20_000 });
  await button('إغلاق', '.composer').click();
  await page.clock.fastForward(61_000);
  page = await auto;
  await page.waitForLoadState();
  assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '9.9.10');
  assert.equal(await page.locator('.update-bar').getByRole('button', { name: 'حدّث الآن' }).count(), 0);

  // Files replaced from outside (an installer, another browser) are picked up too, even while the app is on screen.
  await page.clock.install();
  const file = join(dir, 'app/extension/manifest.json');
  await writeFile(file, (await readFile(file, 'utf8')).replace('9.9.10', '9.9.11'));
  const outside = ctx.waitForEvent('page', { timeout: 25_000 });
  await new Promise((r) => setTimeout(r, 16_000)); // the engine looks at the files every 15 s
  await page.clock.fastForward(5 * 60_000 + 1000);
  page = await outside;
  await page.waitForLoadState();
  assert.equal(await page.evaluate(() => chrome.runtime.getManifest().version), '9.9.11');
  assert.deepEqual(problems, []);
});
