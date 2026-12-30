# دليل النشر والتشغيل المجاني الكامل — Nagy-Board Classroom

يوفر هذا الدليل خطوات إعداد ونشر منصة **Nagy-Board Classroom** بالكامل على بنية تحتية مجانية (استضافة استاتيك + Supabase + Daily.co + Metered TURN + Gemini API) بدون الحاجة لخادم مدفوع.

---

## نظرة عامة على البنية والمكونات

- **الواجهة الأمامية (Static SPA)**: React + Vite + Excalidraw (`npm run build` ينتج مجلد `dist/`).
- **قاعدة البيانات والمصادقة والتخزين والوقت الحقيقي**: Supabase (Auth + Postgres + RLS + Storage + Realtime).
- **نظام الصوت والفيديو الذكي الهجين**:
  - **WebRTC P2P Mesh**: للمجموعات الأقل من 3 طلاب (مجاني بالكامل بدون استهلاك دقائق، يعتمد على STUN + Metered TURN).
  - **Daily.co SFU**: للمجموعات التي تضم 3 طلاب فأكثر (يتم استدعاء Edge Function `daily-session` تلقائياً لتوليد الغرفة والتوكن الآمن).
- **الذكاء الاصطناعي (اختياري)**: Gemini عبر Edge Function `gemini-assist` لحفظ المفتاح على الخادم بعيداً عن المتصفح.

---

## 1. إعداد مشروع Supabase (قاعدة البيانات والتخزين والدوال)

1. أنشئ مشروعاً جديداً مجانياً على [supabase.com](https://supabase.com).
2. من **SQL Editor**، الصق محتوى الملف `supabase/schema.sql` وشغّله بالكامل لإنشاء الجداول، وسياسات الأمان (RLS)، والدوال، وقواعد Storage.
3. من **Storage**، تأكد من وجود الـ Bucket باسم `board-assets` (أو أنشئه إذا لم يُنشأ تلقائياً عبر السكربت مع إبقاء سياسات الصلاحيات من `schema.sql`).
4. من **Authentication → Providers**، فعّل البريد الإلكتروني/كلمة المرور (Email) وأضف رابط موقعك النهائي إلى **Redirect URLs** و**Site URL**.
5. ثبّت أداة **Supabase CLI** وسجّل الدخول واربط مشروعك:
   ```bash
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   ```
6. اضبط أسرار الـ Edge Functions (لا تُضف هذه المفاتيح السرية في `vite.config.js` أو حزمة الواجهة الأمامية):
   ```bash
   npx supabase secrets set \
     DAILY_API_KEY="YOUR_DAILY_API_KEY" \
     GEMINI_API_KEY="YOUR_GEMINI_API_KEY" \
     ALLOWED_ORIGINS="https://your-site.vercel.app,https://your-site.pages.dev,https://your-username.github.io"
   ```
   *(ملاحظة: متغيرات `SUPABASE_URL` و`SUPABASE_ANON_KEY` و`SUPABASE_SERVICE_ROLE_KEY` متوفرة تلقائياً داخل بيئة Supabase Edge Functions).*
7. انشر الدالتين السحابيتين:
   ```bash
   npx supabase functions deploy daily-session
   npx supabase functions deploy gemini-assist
   ```
8. من **Project Settings → API**، انسخ:
   - `Project URL` → لقيمة `SUPABASE_URL`
   - `anon public key` → لقيمة `SUPABASE_ANON_KEY`

---

## 2. إعداد Daily.co (للجلسات الجماعية >= 3 طلاب)

1. أنشئ حساباً مجانياً على [dashboard.daily.co](https://dashboard.daily.co) (يوفر باقة مجانية شهرية للدقائق الجماعية).
2. من قسم **Developers**، انسخ مفتاح **API Key**.
3. أضف المفتاح كسر على Supabase فقط:
   ```bash
   npx supabase secrets set DAILY_API_KEY="your_daily_api_key"
   ```
   تتولى الدالة `daily-session` التحقق من هوية المستخدم والانتماء للحصة ثم إنشاء غرف مؤقتة وإصدار Meeting Tokens آمنة، وتعود تلقائياً إلى `p2p` إذا كان عدد الطلاب أقل من 3.

---

## 3. إعداد خادم TURN مجاني من Metered.ca (لثبات P2P Mesh)

عندما يتصل المعلم والطلاب عبر WebRTC P2P من شبكات مقيدة أو NAT صارم، يضمن خادم TURN نجاح الاتصال:

1. أنشئ حساباً مجانياً على [metered.ca/tools/openrelay](https://www.metered.ca/tools/openrelay/) (أو Metered TURN Free Tier).
2. أنشئ **App** جديد واحصل على بيانات الخادم:
   - عنوان TURN (مثل: `turn:a.relay.metered.ca:80` أو `turns:a.relay.metered.ca:443?transport=tcp`)
   - `username`
   - `credential`
3. أضفها في متغيرات بناء الواجهة الأمامية:
   - `TURN_URL`
   - `TURN_USER`
   - `TURN_PASS`

---

## 4. إعداد مفتاح Gemini API

1. احصل على مفتاح من [Google AI Studio](https://aistudio.google.com/apikey).
2. احفظه بأمان في أسرار Supabase Edge Functions:
   ```bash
   npx supabase secrets set GEMINI_API_KEY="your_gemini_api_key"
   ```
   *(يمكن للمعلم أو المستخدم أيضاً إدخال مفتاحه الشخصي محلياً في نافذة الإعدادات إن رغب).*

---

## 5. ملف متغيرات البيئة المحلي (`.env`)

انسخ `.env.example` إلى `.env` واملأ القيم العامة للواجهة:

```env
SUPABASE_URL="https://YOUR_PROJECT_REF.supabase.co"
SUPABASE_ANON_KEY="YOUR_SUPABASE_ANON_PUBLIC_KEY"
BASE_PATH="/"
TURN_URL="turn:a.relay.metered.ca:80"
TURN_USER="YOUR_METERED_TURN_USERNAME"
TURN_PASS="YOUR_METERED_TURN_CREDENTIAL"
```

للتحقق والبناء محلياً:
```bash
npm install
npm run lint
npm run build
```

---

## 6. النشر المجاني على الاستضافة الاستاتيك

### الخيار أ: Vercel
المشروع مهيأ للعمل مباشرة على Vercel بدون أي بادئة `VITE_` في أسماء المتغيرات:
1. ارفع المستودع إلى GitHub ثم استورده في **Vercel → Add New Project**.
2. اضبط إعدادات البناء:
   - **Framework Preset**: `Vite`
   - **Build Command**: `npm run build`
   - **Output Directory**: `dist`
3. من **Settings → Environment Variables**، أضف المتغيرات التالية (بدون `VITE_`):
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `BASE_PATH` = `/`
   - `TURN_URL`
   - `TURN_USER`
   - `TURN_PASS`
4. بعد النشر، أضف رابط `https://your-site.vercel.app` إلى `ALLOWED_ORIGINS` في Supabase secrets وإلى **Authentication → URL Configuration** في Supabase.

### الخيار ب: Cloudflare Pages
1. ارفع المستودع إلى GitHub.
2. ادخل إلى **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
3. اضبط إعدادات البناء:
   - **Framework preset**: `Vite` (أو None)
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. أضف متغيرات البيئة (**Environment variables**):
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `BASE_PATH` = `/`
   - `TURN_URL`
   - `TURN_USER`
   - `TURN_PASS`
5. بعد النشر، أضف رابط `https://your-project.pages.dev` إلى `ALLOWED_ORIGINS` في Supabase secrets وإلى **Authentication → URL Configuration** في Supabase.

### الخيار ج: GitHub Pages
المشروع يستخدم Hash Routing (`#/...`) ويدعم المسار النسبي `./` في `vite.config.js` مما يجعله يعمل مباشرة على GitHub Pages دون أخطاء 404.

1. من **Settings → Secrets and variables → Actions** في مستودع GitHub، أضف الـ Secrets التالية:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `TURN_URL`
   - `TURN_USER`
   - `TURN_PASS`
2. من **Settings → Pages** اختر **Source: GitHub Actions**.
3. أنشئ ملف `.github/workflows/deploy-pages.yml` التالي:

```yaml
name: Deploy to GitHub Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm
      - run: npm ci
      - run: npm run build
        env:
          BASE_PATH: ./
          SUPABASE_URL: ${{ secrets.SUPABASE_URL }}
          SUPABASE_ANON_KEY: ${{ secrets.SUPABASE_ANON_KEY }}
          TURN_URL: ${{ secrets.TURN_URL }}
          TURN_USER: ${{ secrets.TURN_USER }}
          TURN_PASS: ${{ secrets.TURN_PASS }}
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist

  deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    needs: build
    runs-on: ubuntu-latest
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

---

## 7. منع توقف مشروع Supabase المجاني تلقائياً (GitHub Action كل 4 أيام)

تُجمّد مشاريع Supabase المجانية تلقائياً بعد 7 أيام من عدم النشاط. تم تضمين ملف جاهز في المستودع:
`.github/workflows/supabase-keepalive.yml`

يقوم هذا الإجراء بإرسال طلب REST خفيف كل **4 أيام** (`0 0 */4 * *`) لإبقاء قاعدة البيانات نشطة مجاناً:

1. تأكد من إضافة `SUPABASE_URL` و`SUPABASE_ANON_KEY` في **GitHub Repository → Settings → Secrets and variables → Actions**.
2. فعّل GitHub Actions من تبويب **Actions** في المستودع.
3. يمكنك اختباره فوراً بالضغط على **Run workflow** داخل **Supabase Free-Tier Keepalive**.
