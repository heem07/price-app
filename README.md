# price-app

مقارنة أسعار المتاجر المصرية. الموقع يُنشر من جذر هذا المستودع عبر GitHub Pages،
وقشرة أندرويد تُبنى بواسطة `.github/workflows/android.yml` وتُرفق في Release باسم `price-app.apk`.

## مفتاح التوقيع (Signing key)

كل نسخة تُوقَّع بمفتاح إصدار واحد ثابت، محفوظ فقط كأسرار في المستودع:
`KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`.
نسخة احتياطية مشفّرة بكلمة مرور موجودة في Google Drive داخل مجلد "Price App" باسم
`price-app-keystore.enc` (كلمة المرور محفوظة في خزنة المشروع).

تغيير المفتاح أو `applicationId` (`eg.priceapp.compare`) يقطع سلسلة التحديث:
أندرويد يرفض تركيب نسخة جديدة فوق القديمة، والمستخدم يضطر لحذف التطبيق وفقدان قائمته وملاحظاته.
