<img src="extension/public/icons/icon128.png" alt="SI-Mail logo" width="64" height="64">

# SI-Mail

SI-Mail is a desktop email client with a Chromium extension, a local Node.js mail engine, and optional AI assistance. It connects directly to your mail server over IMAP and SMTP or Exchange Web Services (EWS).

[Quick start](#quick-start) · [Supported accounts](#supported-accounts) · [Privacy and security](#privacy-and-security) · [Development](#development) · [العربية](#العربية)

## Features

- **Mail** — Manage multiple accounts, search and filter folders, handle attachments, save drafts, and get notifications for new mail.
- **Writing and reading** — Use your own API key for Anthropic Claude, OpenAI, or Google Gemini to summarize, translate, extract tasks, prioritize the inbox, and draft replies. You review and send messages from the composer.
- **Optional classification** — Use Jev via OpenRouter or OpenAI Decisions to label messages, surface potential phishing and deadlines, and suggest next steps.
- **Interface** — Use SI-Mail in English or Arabic, with light and dark themes. Open the command palette with `Ctrl+K` or `⌘K`.

## Quick start

**Requirements** — Node.js 22.18 or later and Chrome, Edge, or Brave (Chromium 120 or later) on macOS, Windows, or Linux.

```sh
git clone https://github.com/mmh9009/SI-Mail.git
cd SI-Mail
npm ci
npm run setup
```

1. Open your browser's extensions page (`chrome://extensions`, `edge://extensions`, or `brave://extensions`) and enable **Developer mode**.
2. Select **Load unpacked** and choose the installed extension folder printed by `npm run setup`. That command builds the app and registers the local mail engine for your browser.
3. Open SI-Mail from the toolbar and add a mail account. To enable AI features, choose a provider and enter your API key in SI-Mail's settings.

If setup reports that it found no supported browser, open your browser once and rerun `npm run setup`. After a code change, rerun setup and reload SI-Mail from the extensions page. To uninstall, remove the browser extension and run `npm run uninstall:host`.

## Supported accounts

| Account | Connection |
| --- | --- |
| IMAP and SMTP | Enter the server settings supplied by your mail provider. TLS and STARTTLS are supported. |
| On-premises Microsoft Exchange | EWS with NTLM or Basic authentication over HTTPS. |
| Gmail and Google Workspace | An app password where allowed, or Google OAuth after [setup](#google-and-microsoft-sign-in). |
| Outlook.com, Hotmail, and Microsoft 365 | Microsoft OAuth after [setup](#google-and-microsoft-sign-in). The account must allow IMAP and SMTP access. |
| Yahoo Mail and iCloud Mail | Use the provider's app password. |

### Google and Microsoft sign-in

The public configuration ships with empty OAuth fields. Configure a provider in [si-mail.config.json](si-mail.config.json) in an unpublished checkout, then run `npm run setup` and reload the extension. The build embeds these settings in the engine bundle, so keep private configuration out of public commits and release packages.

- **Google** — Create a **Desktop app** OAuth client and configure consent for the Gmail mail scope (`https://mail.google.com/`). Fill in `oauth.google.clientId` and `oauth.google.clientSecret`. Add test users if the OAuth app is in testing mode. [Google desktop OAuth setup](https://developers.google.com/identity/protocols/oauth2/native-app) · [Gmail mail scopes](https://developers.google.com/workspace/gmail/imap/xoauth2-protocol#oauth_20_scopes)
- **Microsoft** — Register a **Mobile and desktop applications** client in Microsoft Entra, add `http://localhost` as the redirect URI, and fill in `oauth.microsoft.clientId`. To support both Microsoft 365 work accounts and personal Outlook accounts, select the registration audience that includes both. [Microsoft desktop app configuration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-configuration) · [Exchange IMAP and SMTP OAuth](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)

## Privacy and security

- **Mail connections.** The browser launches the local engine through Chromium Native Messaging. The engine connects directly to the configured mail servers. Google and Microsoft sign-in use OAuth with PKCE and a temporary loopback callback.
- **Credentials.** The engine stores mail passwords, OAuth refresh tokens, and AI API keys in the operating system's credential store. Add accounts and API keys through SI-Mail's settings. Redact credentials from logs, screenshots, and issue reports.
- **Message rendering.** Email HTML is sandboxed with scripts disabled. Remote images are blocked until you choose to load them.
- **AI data sharing.** AI actions send relevant content to the selected provider. For example, summarization sends message text and inbox prioritization sends sender details, subject lines, and previews. When automatic classification is enabled, opening a message can send its content to the classification provider. Classification is off by default.
- **Updates.** The local engine checks the published manifest and verifies each update package using the configured public signing key before installing it. By default, updates install by themselves while SI-Mail is closed or has been in a background tab for a minute with no draft or settings open. You can turn this off in **Settings → General**.

## Development

| Directory | Contents |
| --- | --- |
| [`extension/`](extension/) | Chromium extension built with React and Vite. |
| [`engine/`](engine/) | Native Messaging host, mail providers, AI integrations, and secure storage. |
| [`shared/`](shared/) | TypeScript contracts shared by the extension and the engine. |
| [`scripts/`](scripts/) | Build, installation, and release scripts. |

```sh
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

The engine tests use local mock services. The end-to-end suite exercises the built extension in Playwright Chromium.

### Publishing updates

Installed copies read the [update manifest](updates/update.json) from this repository. For a fork, set `updateUrl` to the fork's HTTPS manifest, run `npm run release:key` once, and rebuild and reinstall with `npm run setup`. Keep the private signing key outside Git and back it up securely. The key written to `updatePublicKey` is the public verification key.

For each release, bump the version in `package.json` and `package-lock.json`, then run the release script.

```sh
npm run release -- --notes-en "Release note" --notes-ar "ملاحظات الإصدار"
```

The script builds the app and writes the signed package and manifest to `updates/`. Review the release files before committing the version bump and the `updates/` changes. Pushing those changes to the branch used by `updateUrl` publishes the update. Use `--mandatory` to require the update for older versions or `--min <version>` to require it below a specific version. Changes to the native keyring dependency require a full reinstall.

## License

[MIT](LICENSE)

## العربية

**SI-Mail** تطبيق بريد للمتصفحات المبنية على Chromium، يدعم العربية والإنجليزية ويتصل بخادم البريد مباشرةً عبر محرّك محلي. يمكنك استخدامه لإدارة أكثر من حساب، وقراءة الرسائل والبحث فيها، واستخدام التلخيص والترجمة وصياغة الردود عند إعداد مزوّد ذكاء اصطناعي.

للبدء، ثبّت Node.js ‏22.18 أو أحدث واتبع [خطوات التشغيل](#quick-start). بعد تنفيذ `npm run setup`، فعّل **وضع المطوّر** في صفحة الإضافات واختر **Load unpacked**، ثم حدّد المجلد الذي طبعه أمر التثبيت. افتح SI-Mail وأضف حساب بريدك من الإعدادات. بعد ذلك تُثبَّت التحديثات تلقائيًا دون خطوات منك.

تُحفظ كلمات المرور ومفاتيح API في خزنة النظام. عند استخدام ميزات الذكاء الاصطناعي، يرسل التطبيق المحتوى اللازم إلى المزوّد الذي اخترته. راجع [الخصوصية والأمان](#privacy-and-security) قبل تفعيل التصنيف التلقائي.
