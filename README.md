<img src="extension/public/icons/icon128.png" alt="SI-Mail logo" width="64" height="64">

# SI-Mail

SI-Mail is a desktop email client with a Chromium extension, a local Node.js mail engine, and optional AI assistance. It connects directly to your mail server over IMAP and SMTP or Exchange Web Services (EWS).

[Install](#install) · [Build from source](#build-from-source) · [Supported accounts](#supported-accounts) · [Privacy and security](#privacy-and-security) · [Development](#development) · [العربية](#العربية)

## Features

- **Mail** — Manage multiple accounts, search and filter folders, preview attachments in the reader, save drafts, and get notifications for new mail.
- **Writing and reading** — Use your own API key for Anthropic Claude, OpenAI, Google Gemini, or DeepSeek to summarize, translate, extract tasks, prioritize the inbox, and draft replies. You review and send messages from the composer, except for the automatic replies you set up yourself.
- **Optional classification** — Use TypeSafe Jev or OpenAI Decisions to label messages, explain whether they are spam, surface potential phishing and deadlines, and suggest next steps. Add your own categories, such as one-time codes or meetings, and new mail is sorted into them.
- **Automatic actions** — Forward spam to an address you choose, and answer new mail by rules you write ("if the message asks for a new service, reply with…"). Replies go out only when you are in **To**. Both are off by default.
- **Colors** — Tint the message list by To, Cc, sender, category, priority, and more, and filter it by any color.
- **Calendar and reminders** — Keep appointments with reminders and repetition, and create them from a message with the date filled in by AI. The calendar is stored on this computer and does not sync with other calendars. Reminders appear while the browser is running.
- **Interface** — Use SI-Mail in English or Arabic, with light and dark themes. Open the command palette with `Ctrl+K` or `⌘K`.

## Install

| Mac (macOS 13.5 or later) | Windows (10 or 11) |
| --- | --- |
| [**Download SI-Mail-Mac.pkg**](https://github.com/mmh9009/SI-Mail/releases/latest/download/SI-Mail-Mac.pkg) | [**Download SI-Mail-Windows.exe**](https://github.com/mmh9009/SI-Mail/releases/latest/download/SI-Mail-Windows.exe) |

1. Open the file. It includes everything SI-Mail needs and installs for your user only. It is not signed, so your system shows a warning the first time:
   - **Windows** — Select **More info**, then **Run anyway**.
   - **Mac** — Close the message, open **System Settings → Privacy & Security**, and select **Open Anyway**.
2. Follow the illustrated page that opens: turn on **Developer mode** and drag the folder onto the extensions page. SI-Mail opens by itself, and later updates install automatically.

On a Mac, you can paste this line into Terminal instead, which avoids the warning:

```sh
curl -fsSL https://raw.githubusercontent.com/mmh9009/SI-Mail/main/install.sh | bash
```

To uninstall, remove the browser extension. Then, on Windows, remove SI-Mail from **Settings → Apps**; on a Mac, run this in Terminal (your account settings are kept):

```sh
cd ~/Library/Application\ Support/SI-Mail && runtime/node register.mjs --uninstall
```

## Build from source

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

If you install another browser later, open it once and rerun `npm run setup`. After a code change, rerun setup and reload SI-Mail from the extensions page. To uninstall, remove the browser extension and run `npm run uninstall:host`.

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
- **AI data sharing.** AI actions send relevant content to the selected provider. For example, summarization sends message text and inbox prioritization sends sender details, subject lines, and previews. When automatic classification is enabled, opening a message can send its content to the classification provider. If you classify mail on arrival or turn on automatic actions, the text of every new inbox message is sent to that provider without opening it. Automatic replies worded by AI also send the message to your writing provider. Adding an event from a message sends its text there too. Classification and automatic actions are off by default.
- **Fonts in sent mail.** Unless you choose Segoe UI in the composer, sent messages link to IBM Plex Sans Arabic on Google Fonts, so a recipient's mail program may load it from Google.
- **Automatic mail.** Automatic replies skip spam, automated senders, mailing lists, and your own accounts. Each rule answers a sender at most once in 24 hours. Forwarded spam contains the text only, without attachments.
- **Updates.** The local engine checks the published manifest and verifies each update package using the configured public signing key before installing it. By default, updates install by themselves while SI-Mail is closed, in a background tab, or untouched for five minutes, with no draft or settings open. The open message is restored afterwards. You can turn this off in **Settings → General**.

## Development

| Directory | Contents |
| --- | --- |
| [`extension/`](extension/) | Chromium extension built with React and Vite. |
| [`engine/`](engine/) | Native Messaging host, mail providers, AI integrations, and secure storage. |
| [`shared/`](shared/) | TypeScript contracts shared by the extension and the engine. |
| [`scripts/`](scripts/) | Build, installation, and release scripts. |
| [`installer/`](installer/) | Mac and Windows installers. |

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

Bump the version in `package.json` and `package-lock.json` with every change. To publish the resulting version, run the release script.

```sh
npm run release -- --notes-en "Release note" --notes-ar "ملاحظات الإصدار"
```

The script builds the app and writes the signed package and manifest to `updates/`. Review the release files before committing the version bump and the `updates/` changes. Pushing those changes to the branch used by `updateUrl` publishes the update. Use `--mandatory` to require the update for older versions or `--min <version>` to require it below a specific version. Changes to the native keyring dependency require a full reinstall.

Pushing a version tag, such as `v0.3.1`, makes GitHub build both installers, install each one on a real machine, and publish them as a release if every check passes.

## License

[MIT](LICENSE)

## العربية

**SI-Mail** تطبيق بريد للمتصفحات المبنية على Chromium، يدعم العربية والإنجليزية ويتصل بخادم البريد مباشرةً عبر محرّك محلي. يمكنك استخدامه لإدارة أكثر من حساب، وقراءة الرسائل والبحث فيها، واستخدام التلخيص والترجمة وصياغة الردود عند إعداد مزوّد ذكاء اصطناعي.

للبدء، نزّل ملف التثبيت وافتحه: [**Mac**](https://github.com/mmh9009/SI-Mail/releases/latest/download/SI-Mail-Mac.pkg) أو [**Windows**](https://github.com/mmh9009/SI-Mail/releases/latest/download/SI-Mail-Windows.exe). الملف غير موقّع، لذلك يظهر تحذير في أول مرة:

- **Windows** — اضغط **More info** ثم **Run anyway**.
- **Mac** — أغلق الرسالة، وافتح **إعدادات النظام ← الخصوصية والأمن**، واضغط **فتح على أي حال**.

بعدها تظهر صفحة مصوّرة: شغّل **وضع المطوّر** واسحب المجلد إلى صفحة الإضافات. يُفتح SI-Mail وحده لتضيف حساب بريدك، ثم تُثبَّت التحديثات تلقائيًا دون خطوات منك.

تُحفظ كلمات المرور ومفاتيح API في خزنة النظام. عند استخدام ميزات الذكاء الاصطناعي، يرسل التطبيق المحتوى اللازم إلى المزوّد الذي اخترته. راجع [الخصوصية والأمان](#privacy-and-security) قبل تفعيل التصنيف التلقائي.

من **الإعدادات ← التصنيف الفوري** يمكنك إضافة تصنيفاتك، وتحويل البريد المزعج تلقائيًا إلى عنوان محدد، وكتابة قواعد للرد التلقائي على الرسائل الموجّهة إليك في خانة «إلى». ومن **الإعدادات ← الألوان** تلوّن قائمة الرسائل. يحفظ **التقويم** مواعيدك على هذا الجهاز ويذكّرك بها طالما المتصفح يعمل، ولا يتزامن مع تقويمات أخرى.
