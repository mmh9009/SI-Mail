# SI-Mail – بريد ذكي

إضافة Chrome تعمل كتطبيق بريد كامل مدعوم بالذكاء الاصطناعي. تتصل بسيرفر بريدك مباشرة (Exchange أو Gmail أو Hotmail/Outlook أو أي IMAP/SMTP)، وتستخدم مفتاحك الخاص من Claude أو OpenAI أو Gemini.

## التشغيل

المتطلبات: Node.js 22.18 أو أحدث، وChrome أو Edge أو Brave.

```sh
git clone https://github.com/mmh9009/SI-Mail.git
cd SI-Mail
npm install
npm run setup
```

ثم مرة واحدة في المتصفح:

1. افتح `chrome://extensions` وفعّل **Developer mode**.
2. اضغط **Load unpacked** واختر مجلد الإضافة الذي يطبعه `npm run setup` في آخر سطر. على Mac: `~/Library/Application Support/SI-Mail/extension` (في نافذة الاختيار اضغط `⌘⇧G` والصق المسار).
   اترك Developer mode مفتوحًا: Chrome يعطّل الإضافات المحلية إذا أُغلق.
3. اضغط أيقونة الإضافة، وأضف حساب البريد، ثم مفتاح الذكاء الاصطناعي من الإعدادات.

بعد أي تعديل في الكود: `npm run setup` ثم زر التحديث في صفحة الإضافات. لإزالة المحرّك: `npm run uninstall:host`.

## لماذا يوجد محرّك محلي؟

المتصفحات لا تسمح للإضافات بفتح اتصال IMAP أو SMTP. لذلك يشغّل المتصفح برنامجًا صغيرًا على جهازك (Native Messaging) يتولى الاتصال بالسيرفرات. لا يفتح أي منفذ على الشبكة، ولا يقبل الاتصال إلا من هذه الإضافة، ويتوقف مع إغلاق المتصفح.

## المميزات

- **البريد:** المجلدات، البحث، الفلاتر، التحديد الجماعي، رد / رد على الكل / إعادة توجيه، مسودات، مرفقات، توقيع، نقل، أرشفة، بريد مزعج، طباعة، أكثر من حساب، إشعارات البريد الجديد.
- **الذكاء الاصطناعي:** تلخيص، ترجمة، استخراج المهام، سؤال عن الرسالة، ترتيب الوارد حسب الأهمية، كتابة ردود ورسائل من ملاحظات بأي لهجة، وتقصير وتصحيح وترجمة ما تكتبه. لا يرسل الذكاء الاصطناعي أي رسالة بنفسه أبدًا.
- **التصنيف الفوري:** موديلات القرارات (Jev عبر OpenRouter أو OpenAI Decisions) تحدد عند فتح الرسالة أهميتها وموضوعها وعلاماتك الخاصة والخطوة المناسبة، وتنبّه للاحتيال والمواعيد النهائية. اقتراحات فقط، ولا تنفّذ شيئًا.
- **التحديث الآلي:** تنبيه أو تحديث إجباري من ملف JSON.
- **الواجهة:** شاشة يومية بأهم الرسائل، لوحة أوامر سريعة، قائمة جانبية قابلة للطي، عربي وإنجليزي، فاتح وداكن.
- **الاختصارات:** `Ctrl/⌘+K` الأوامر السريعة، `J`/`K` التالي/السابق، `R` رد، `A` رد على الكل، `F` إعادة توجيه، `C` رسالة جديدة، `/` بحث، `Delete` حذف، `Ctrl/⌘+Enter` إرسال.

## الأنواع المدعومة

| النوع | ملاحظات |
|---|---|
| Exchange 2013 / 2016 / 2019 / SE على سيرفر الشركة | عبر EWS، بدخول NTLM أو Basic |
| أي سيرفر IMAP + SMTP | SSL/TLS أو STARTTLS |
| Gmail / Google Workspace | «كلمة مرور للتطبيقات»، أو الدخول من صفحة Google بعد [الإعداد](#الدخول-بحساب-google-أو-microsoft) |
| Hotmail / Outlook.com / Microsoft 365 | الدخول من صفحة Microsoft فقط، بعد [الإعداد](#الدخول-بحساب-google-أو-microsoft). فعّل IMAP من إعدادات Outlook.com أولًا |
| Yahoo وiCloud | تحتاج «كلمة مرور للتطبيقات» |

بروتوكول MAPI نفسه غير مستخدم؛ EWS يصل إلى نفس صندوق البريد على نفس السيرفر.

## الدخول بحساب Google أو Microsoft

كل شركة تطلب تسجيل التطبيق باسمك مرة واحدة. ضع الناتج في `si-mail.config.json` ثم شغّل `npm run setup`.

**Microsoft (Hotmail / Outlook / 365):** من [Entra admin center](https://entra.microsoft.com) ثم App registrations ثم New registration:

1. الحسابات المدعومة: *Accounts in any organizational directory and personal Microsoft accounts*.
2. Redirect URI: النوع *Public client/native (mobile & desktop)* والقيمة `http://localhost`.
3. انسخ *Application (client) ID* إلى `oauth.microsoft.clientId`. لا يوجد secret.

حسابات الشركات على 365 قد تحتاج موافقة مدير النظام عندها.

**Google:** من [Google Cloud Console](https://console.cloud.google.com) أنشئ مشروعًا، واضبط شاشة الموافقة، ثم أنشئ OAuth client من نوع *Desktop app*:

1. أضف النطاق `https://mail.google.com/`.
2. انسخ `clientId` و`clientSecret` إلى `oauth.google`.
3. في وضع Testing يعمل الدخول للحسابات المضافة كـ test users فقط، وينتهي كل 7 أيام. النشر للعموم يتطلب مراجعة Google لهذا النطاق.

## إصدار تحديث

الإضافة تفحص ملف JSON واحدًا على أي رابط HTTPS عند الفتح وكل 6 ساعات.

مرة واحدة:

1. `npm run release:key` ينشئ مفتاح التوقيع في `~/.config/si-mail/release-key.pem`، خارج المستودع. **احتفظ بنسخة احتياطية منه ولا تشاركه ولا ترفعه**؛ بدونه لن تقبل النسخ المثبتة أي تحديث.
2. `updateUrl` في `si-mail.config.json` يشير إلى [updates/update.json](updates/update.json) في هذا المستودع. من يعمل نسخة خاصة (fork) يغيّر الرابط وينشئ مفتاحه.

لكل إصدار: ارفع `version` في `package.json`، ثم:

```sh
npm run release -- --notes-ar "ميزة أولى|إصلاح ثانٍ" --notes-en "First|Second"
npm run release -- --mandatory --notes-ar "تحديث أمني"
```

ثم ارفع التغييرات (`git add -A`، `git commit`، `git push`). يصل الملف الجديد خلال دقائق لأن GitHub يخزّنه مؤقتًا. شكل `update.json`:

```json
{
  "version": "0.3.0",
  "mandatory": false,
  "minVersion": "0.2.0",
  "notes": { "ar": ["ميزة أولى"], "en": ["First"] },
  "package": { "url": "si-mail-0.3.0.json.gz", "sha256": "…", "signature": "…" }
}
```

- `mandatory: true` يوقف كل الإصدارات الأقدم حتى تُحدَّث، و`minVersion` يوقف الأقدم منه فقط. يمكن تعديلهما وتعديل `notes` من موقع GitHub مباشرة دون توقيع جديد.
- إذا تعذّر الوصول للملف يستمر التطبيق في العمل، حتى لا ينقطع أحد عن بريده.
- إذا تغيّر إصدار `@napi-rs/keyring` يلزم تثبيت كامل بدل التحديث الآلي.

## الأمان والخصوصية

- كلمات المرور ومفاتيح الـ API في خزنة النظام (Keychain / Credential Manager)، وليست في المتصفح ولا في ملف الإعدادات.
- كلمة المرور المحفوظة لا تُرسل أبدًا إلى عنوان سيرفر مختلف عن الذي حُفظت له.
- الرسائل تُعرض في إطار معزول بلا JavaScript، والصور الخارجية محجوبة حتى تسمح بها.
- الدخول بحساب Google أو Microsoft يتم في صفحتهم الرسمية (OAuth مع PKCE)، ويُحفظ إذن الدخول في خزنة النظام.
- التحديث لا يُثبَّت إلا إذا كان موقّعًا بمفتاحك الخاص.
- نص الرسالة يُرسل لمزوّد الذكاء الاصطناعي عند الضغط على أحد أزراره. **الاستثناء الوحيد** هو التصنيف الفوري إذا شغّلته مع خيار «بمجرد فتحها»: يُرسل نص كل رسالة تفتحها. طلبات OpenRouter مقصورة على المسارات التي لا تحتفظ بالبيانات. **راجع سياسة شركتك قبل استخدامه مع رسائل فيها بيانات مرضى.**

## للمطورين

```
shared/     العقد المشترك بين الواجهة والمحرّك (types.ts)
engine/     المحرّك: providers/ (imap, ews, ntlm) و ai/ و framing و store
extension/  الإضافة: React + Vite
scripts/    بناء المحرّك وتثبيته
```

```sh
npm run typecheck
npm test            # المحرّك أمام سيرفرات وهمية
npm run build && npm run test:e2e   # الإضافة داخل Chromium حقيقي (أول مرة: npx playwright install chromium)
```
