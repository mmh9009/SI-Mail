/// <reference path="./hoodiecrow.d.ts" />
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import hoodiecrow from 'hoodiecrow-imap';
import { SMTPServer } from 'smtp-server';
import type { AccountConfig } from '../../../shared/types.ts';

export const USER = 'mona@example.test';
export const PASS = 'correct horse';

export const mime = (h: { from: string; subject: string; date: string; to?: string; id?: string }, body: string, type = 'text/plain; charset=utf-8') =>
  [`From: ${h.from}`, `To: ${h.to ?? USER}`, `Subject: =?utf-8?B?${Buffer.from(h.subject).toString('base64')}?=`, `Date: ${h.date}`,
    `Message-ID: ${h.id ?? `<${Math.abs(hash(h.subject))}@example.test>`}`, 'MIME-Version: 1.0', `Content-Type: ${type}`,
    ...(type.startsWith('multipart') ? [] : ['Content-Transfer-Encoding: base64']), '',
    type.startsWith('multipart') ? body : Buffer.from(body).toString('base64').replace(/.{76}/g, '$&\r\n')].join('\r\n');
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7);

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function samplePdf(): string {
  const page = (contents: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 160] /Contents ${contents} 0 R >>`;
  const stream = (color: string) => {
    const draw = `${color} rg 25 50 70 60 re f\n`;
    return `<< /Length ${draw.length} >>\nstream\n${draw}endstream`;
  };
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>', page(4), stream('1 0 0'), page(6), stream('0 0 1')];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return pdf + `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}
export const SAMPLE_PDF = samplePdf();

export const RICH = mime(
  { from: '"Sarah Al-Qahtani" <sarah@partner.test>', subject: 'Updated price list & home visits', date: 'Sun, 20 Dec 2026 09:30:00 +0300', id: '<rich-1@partner.test>' },
  ['--mix', 'Content-Type: multipart/related; boundary=rel', '', '--rel', 'Content-Type: text/html; charset=utf-8', '',
    '<p>Dear Mona,</p><table dir="rtl" width="600" align="center" onclick="x()"><tr><td colspan="2">cell</td></tr></table><a href="javascript:alert(1)">bad</a><p>Can your team start the <b>home visits</b> for the 12 patients next Sunday?</p><img src="cid:logo@x"><img src="https://tracker.test/pixel.gif"><script>window.top.pwned=1</script><p><a href="https://partner.test/prices">Prices</a></p>',
    '--rel', 'Content-Type: image/png', 'Content-ID: <logo@x>', 'Content-Disposition: inline; filename=logo.png', 'Content-Transfer-Encoding: base64', '', PNG, '--rel--',
    '--mix', 'Content-Type: application/pdf; name=prices.pdf', 'Content-Disposition: attachment; filename=prices.pdf', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(SAMPLE_PDF).toString('base64').replace(/.{76}/g, '$&\r\n'),
    '--mix', 'Content-Type: image/png', 'Content-Disposition: attachment; filename=photo.png', 'Content-Transfer-Encoding: base64', '', PNG,
    '--mix', 'Content-Type: text/html; charset=utf-8', 'Content-Disposition: attachment; filename=details.html', 'Content-Transfer-Encoding: base64', '',
    Buffer.from('<strong>معاينة كنص</strong>').toString('base64'), '--mix--', ''].join('\r\n'), 'multipart/mixed; boundary=mix');

export const ARABIC = mime(
  { from: '=?utf-8?B?2K7Yp9mE2K8g2KfZhNi52KrZitio2Yo=?= <khaled@insurer.test>', subject: 'تقرير المطالبات المرفوضة لشهر نوفمبر', date: 'Mon, 21 Dec 2026 11:00:00 +0300' },
  'السلام عليكم،\n\nنأمل تزويدنا بتقرير المطالبات المرفوضة لشهر نوفمبر قبل يوم الخميس.\n\nمع التحية،\nخالد العتيبي');

export async function startImap(extra: { flags?: string[]; raw: string }[] = [], plugins = ['UIDPLUS', 'MOVE'], accessToken?: string) {
  const imap = hoodiecrow({
    plugins: [...plugins, 'IDLE', 'SPECIAL-USE', 'NAMESPACE', 'LIST-STATUS', 'LITERALPLUS', 'ID', 'ENABLE'],
    users: { [USER]: { password: PASS, ...(accessToken ? { xoauth2: { accessToken, sessionTimeout: 3600_000 } } : {}) } },
    storage: {
      INBOX: { messages: [{ raw: RICH }, { raw: ARABIC, flags: ['\\Seen'] }, ...extra] },
      '': {
        separator: '/',
        folders: {
          Sent: { 'special-use': '\\Sent' }, Drafts: { 'special-use': '\\Drafts' }, Trash: { 'special-use': '\\Trash' },
          Junk: { 'special-use': '\\Junk' }, Projects: { folders: { 'Home Care': {} } },
        },
      },
    },
  });
  await new Promise<void>((r) => imap.listen(0, r));
  return { imap, port: (imap.server.address() as AddressInfo).port };
}

export interface Received { from: string; to: string[]; raw: string }
export async function startSmtp(accessToken?: string) {
  const received: Received[] = [];
  const smtp = new SMTPServer({
    allowInsecureAuth: true, ...(accessToken ? { authMethods: ['XOAUTH2'] } : {}), disabledCommands: ['STARTTLS'],
    onAuth: (a, _s, cb) => (a.username === USER && (accessToken ? a.accessToken === accessToken : a.password === PASS) ? cb(null, { user: USER }) : cb(new Error('Invalid login'))),
    onData: (stream, s, cb) => {
      const parts: Buffer[] = [];
      stream.on('data', (d) => parts.push(d));
      stream.on('end', () => { received.push({ from: (s.envelope.mailFrom as { address: string }).address, to: s.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(parts).toString() }); cb(); });
    },
  });
  smtp.on('error', () => {});
  smtp.listen(0, '127.0.0.1');
  await once(smtp.server, 'listening');
  return { smtp, received, port: (smtp.server.address() as AddressInfo).port };
}

export const imapAccount = (imapPort: number, smtpPort: number): AccountConfig => ({
  id: 'a1', type: 'imap', name: 'منى Mona', email: USER, username: USER,
  imap: { host: '127.0.0.1', port: imapPort, security: 'none' }, smtp: { host: '127.0.0.1', port: smtpPort, security: 'none' },
});
