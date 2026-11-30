# الأدوات والملفات والإسناد

## GSAP الرسمية

فُحص [مستودع GSAP Skills الرسمي](https://github.com/greensock/gsap-skills) عند `aed9cfd3277740755f6bfc1155c7aa645403b760` وREADME وLICENSE وملفات core/timeline/scrolltrigger/plugins/performance. ثُبتت المهارات الخمس بطريقة النسخ إلى مجلد مهارات Codex كما تسمح تعليمات المستودع؛ لم تشغّل أداة تثبيت خارجية أو سكربت مجهول أو تثبيت عالمي. المهارات نفسها MIT، وليست ترخيص مكتبة GSAP.

المكتبة الفعلية **GSAP 3.15.1**، مثبتة بإصدار صريح و`--ignore-scripts` داخل `.local/motion-tools` المعزول، ثم جُمّع core/CSSPlugin إلى ESM مصغر بواسطة esbuild الموجود. ملف الإنتاج `public/vendor/gsap/gsap-3.15.1.js` يحتفظ بإشعارات GreenSock. الترخيص هو [Standard No Charge GSAP License](https://gsap.com/community/standard-license/) وليس MIT؛ يسمح بالاستخدام التجاري العادي، مع قيود تخص أدوات بناء الحركات المرئية المنافسة. هذا التكامل ينفذ حركات واجهة محددة، ولا يضيف محررًا مرئيًا لحركات GSAP. ملف LICENSE.txt يوضح المصدر والترخيص.

لا ScrollTrigger أو ScrollSmoother أو React أو مكتبة ثانية للتحكم بنفس الخصائص. حركات الصفحة العامة الموجودة محفوظة. الدالة `animateSurface` تستخدم timeline وmatchMedia، transform/opacity فقط، وتنظف السياق عند الإكمال وإغلاق الحوار ومغادرة الصفحة. Reduced Motion يتجنب تحميل المكتبة من الأصل إن لم تكن قد حُمّلت بتفاعل سابق. لا حركة لوحدات QR أو صورة الرمز؛ الحركة في رأس بطاقة المشاركة وحوارات الموظفين. أُوقفت cross-document snapshots السينمائية لمسارات الإدارة والموظفين لتجنب تداخل صفحات العمليات الحساسة.

فحص مكتبات NPM: GSAP لا يتطلب سكربت تثبيت. jsQR **1.4.0، Apache-2.0** قارئ اختبار فقط، ثُبت محليًا مع تعطيل scripts ولم يُشحن إلى العميل. الاختبار يحقنه من مسار اختبار same-origin ثم يفك صور PNG المصيّرة من SVG لكل قالب؛ لا جلب خارجي أو خدمة مدفوعة. Playwright الموجود **1.62.1** وChrome النظام، axe-core/playwright **4.14.1**، وLighthouse **13.6.0** من أدوات الجولة السابقة. PostgreSQL المحلي **18.3** بمسار مؤقت مستقل وخادم loopback، دون خدمة نظام أو قاعدة حقيقية.

## خريطة التغيير

| المجال | الملفات الرئيسية | الغرض |
|---|---|---|
| الهوية | `server/auth.mjs`, `administration*.mjs`, `owner-bootstrap.mjs`, `account-recovery.mjs` | جلسات الإدارة، كلمة مرور المالك، الدعوات، منع المسارات البديلة للتصعيد |
| التفويض | `server/control-center.mjs`, `control-local.mjs`, `trial/postgres.mjs` | صلاحية لكل API ومعاملة، عزل اللقطة المعتمدة، بقاء سلطة الإيجار |
| القاعدة | `006_administration.sql`, `0009_owner_staff.sql` | هويات وصلاحيات ودعوات وجلسات وفهارس وRLS للمراجعة |
| الواجهة | `public/administration.js`, `control-center.js/css`, `main.js` | دخول المالك والموظف، الجدول، المحرر، الحوارات، RTL |
| المشاركة | `invitation-share.js`, `share-card.js`, `qr-url.js`, `dashboard.js`, `invitation.js` | تطوير QR الموجود، PNG/SVG وهوية النسخة وخصوصية الرابط |
| الحركة | `purpose-motion.js`, `navigation-motion.js`, `vendor/gsap` | GSAP بعد التفاعل فقط وتنظيفه، منع التراكب الإداري، مزامنة Reduced Motion |
| المعاينة | `scripts/bootstrap-owner.mjs`, `owner-preview.mjs` | تهيئة محدودة وقاعدة صناعية منفصلة |
| التحقق | `tests/administration*`, `branded-qr-browser.mjs`, `share-card.test.mjs`, سيناريو PostgreSQL | API وDB والمتصفح والمسح الآلي والتزامن والوصولية |

لم تتغير package.json أو اعتماديات المنتج الجذرية أو ملفات القوالب الثمانين أو ملفات الحزمة المرجعية. بقيت إسنادات Unslop وهوية PR #8 محفوظة. لا صور مولدة أو أصول مرجعية جديدة أو حسابات إنتاج في المخرجات.
