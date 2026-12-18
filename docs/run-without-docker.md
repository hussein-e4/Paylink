# PayLink: دليل التشغيل (من غير Docker)

مشروع **NestJS + PostgreSQL**. بعد التشغيل، الـ Swagger بيفتح على `http://localhost:3000/api`.
الـ Redis اختياري: لو `REDIS_URL` مش متحدد، المشروع بيستخدم event bus جوه نفس العملية.

## الفهرس

1. [المتطلبات](#1-المتطلبات)
2. [اختار قاعدة البيانات](#2-اختار-قاعدة-البيانات)
3. [الطريقة A: Neon (أونلاين، من غير تثبيت)](#3-الطريقة-a-neon-أونلاين-من-غير-تثبيت)
4. [الطريقة B: PostgreSQL على جهازك](#4-الطريقة-b-postgresql-على-جهازك)
5. [تشغيل المشروع](#5-تشغيل-المشروع)
6. [تجربة الـ API في Swagger](#6-تجربة-الـ-api-في-swagger)
7. [تشغيل الـ tests](#7-تشغيل-الـ-tests)
8. [مشاكل شائعة وحلولها](#8-مشاكل-شائعة-وحلولها)
9. [ملاحظات أمان](#9-ملاحظات-أمان)

---

## 1) المتطلبات

| الأداة | ملاحظة |
|--------|--------|
| **Node.js 24+** | اتأكد بـ `node -v` |
| **npm** | بيجي مع Node |
| **قاعدة PostgreSQL** | إما Neon (الطريقة A) أو متثبتة على جهازك (الطريقة B) |

كل الأوامر في **PowerShell** على Windows.

---

## 2) اختار قاعدة البيانات

| | Neon (A) | PostgreSQL محلي (B) |
|---|---|---|
| التثبيت | مفيش | محتاج installer |
| محتاج إنترنت | أيوه | لأ |
| السرعة | أبطأ شوية (بعيد عن جهازك) | أسرع |
| الأنسب لـ | تجربة سريعة | تشغيل الـ tests وشغل أوفلاين |

تقدر تستخدم الاتنين: Neon للـ API، والمحلي للـ tests.

---

## 3) الطريقة A: Neon (أونلاين، من غير تثبيت)

### 3.1 التسجيل وعمل المشروع

1. افتح **https://neon.tech** ودوس **Sign up**.
2. سجّل بحساب Google أو GitHub أو إيميل.
3. هيطلب منك إنشاء **Project**: اكتب اسم (مثلاً `paylink`)، واختار أقرب **Region** (مثلاً Frankfurt).
4. دوس **Create project**. هيتعمل تلقائياً database اسمها `neondb` و role اسمه `neondb_owner`.

### 3.2 الحصول على الـ connection string

1. من الـ Dashboard دوس **Connect**.
2. اتأكد من الإعدادات:
   - **Branch:** `production`
   - **Database:** `neondb`
   - **Role:** `neondb_owner`
   - **Connection pooling: مقفول (OFF)**. ده مهم عشان الـ migrations.
3. دوس **Show password** وبعدين **Copy snippet**.
4. هتلاقي string بالشكل ده:
   ```
   postgresql://neondb_owner:PASSWORD@ep-xxxx.region.aws.neon.tech/neondb?sslmode=require&channel_binding=require
   ```
5. لو ظهرت مشاكل اتصال، **امسح** `&channel_binding=require` من الآخر.

### 3.3 تجهيز الجداول (مرة واحدة)

من فولدر المشروع:

```powershell
npm ci
$env:DATABASE_URL='الصق_الـ_connection_string_هنا'
node scripts/migrate.js
node scripts/seed.js
```

المفروض يظهر:
```
applied 001_schema.sql
applied 002_biller_integration.sql
applied 003_notifications_dedup.sql
applied 004_settlement_processed.sql
seeded billers
```

> تحذير `SECURITY WARNING ... verify-full` عادي ومش خطأ.

> لو الباسورد فيه رموز خاصة (`@` `#` `%`) خلي الـ string بين **single quotes** `'...'` زي فوق.

بعد كده كمّل من [القسم 5](#5-تشغيل-المشروع).

---

## 4) الطريقة B: PostgreSQL على جهازك

### 4.1 التثبيت

**الطريقة 1: الـ installer**
1. حمّل من **https://www.postgresql.org/download/windows** (زرار Download the installer).
2. من شاشة المكونات سيب علامة على **PostgreSQL Server** و **Command Line Tools** (فيه `psql`).
3. اختار **كلمة سر** للمستخدم `postgres` واكتبها في مكان آمن. مفيش مكان تتشاف فيه بعد كده.
4. سيب البورت `5432` وكمّل لحد النهاية.

**الطريقة 2: winget** (PowerShell كـ Administrator)
```powershell
winget install PostgreSQL.PostgreSQL.17
```

### 4.2 إضافة `psql` للـ PATH (اختياري)

عشان تكتب `psql` من أي مكان:
1. Start ← اكتب **Environment Variables** ← **Edit the system environment variables**.
2. **Environment Variables** ← اختار **Path** تحت System variables ← **Edit** ← **New**.
3. ضيف: `C:\Program Files\PostgreSQL\17\bin` (غيّر 17 لنسختك).
4. اقفل PowerShell وافتح واحد جديد، وجرّب `psql --version`.

لو ما ضفتش الـ PATH، استخدم المسار الكامل في كل أمر:
```powershell
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" --version
```

### 4.3 عمل الـ databases

```powershell
$env:PGPASSWORD='كلمة_السر'
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -U postgres -h 127.0.0.1 -c "CREATE DATABASE paylink_db;"
& "C:\Program Files\PostgreSQL\17\bin\psql.exe" -U postgres -h 127.0.0.1 -c "CREATE DATABASE paylink_test;"
```

- `paylink_db`: لتشغيل الـ API.
- `paylink_test`: للـ tests بس (الـ tests بتمسح الجداول، فمتخلطهمش).

### 4.4 نسيت كلمة السر؟ (Reset)

1. افتح PowerShell **كـ Administrator**.
2. عدّل ملف الـ authentication:
   ```powershell
   notepad "C:\Program Files\PostgreSQL\17\data\pg_hba.conf"
   ```
3. غيّر `scram-sha-256` لـ `trust` في السطور اللي فيها `127.0.0.1/32` و`::1/128`، واحفظ.
4. أعد تشغيل الخدمة:
   ```powershell
   Restart-Service postgresql-x64-17
   ```
   (لو الاسم مختلف: `Get-Service *postgres*`)
5. ادخل من غير باسورد:
   ```powershell
   & "C:\Program Files\PostgreSQL\17\bin\psql.exe" -U postgres -h 127.0.0.1
   ```
6. جوه `postgres=#` اكتب (كل سطر لوحده، وبـ `;` في الآخر):
   ```sql
   ALTER USER postgres WITH PASSWORD 'NewPassword123';
   \q
   ```
   استخدم حروف وأرقام بس (من غير `\` أو `@` أو `#`).
7. **ارجع `pg_hba.conf` لـ `scram-sha-256`** وأعد تشغيل الخدمة تاني. متسيبهوش `trust`.

> الأوامر اللي بتبدأ بـ `PS C:\...>` بتتكتب في PowerShell. والأوامر اللي بتبدأ بـ `postgres=#` بتتكتب جوه psql. متخلطش بينهم.

### 4.5 تجهيز الجداول (مرة واحدة)

```powershell
cd C:\Users\Omar\.vscode\Paylink
npm ci
$env:DATABASE_URL='postgresql://postgres:كلمة_السر@localhost:5432/paylink_db'
node scripts/migrate.js
node scripts/seed.js
```

الـ string المحلي مش محتاج `?sslmode=require`.

---

## 5) تشغيل المشروع

محتاج **4 تيرمنالات** (في VS Code دوس `+` في الـ Terminal).

### 5.1 الـ mock billers (3 تيرمنالات)

```powershell
cd mocks
node electroco.mjs     # بورت 4001
```
```powershell
cd mocks
node aquaco.mjs        # بورت 4002
```
```powershell
cd mocks
node topupnet.mjs      # بورت 4003
```

سيبهم شغالين. الـ API بيلاقيهم تلقائياً على `localhost:4001/4002/4003`.

### 5.2 الـ API (تيرمنال رابع، من فولدر المشروع)

```powershell
$env:DATABASE_URL='الـ_connection_string_بتاعك'
npm run start:dev
```

لما تشوف `Nest application successfully started`:

- **Swagger:** http://localhost:3000/api
- **Health:** http://localhost:3000/health

> `$env:DATABASE_URL` بيتحدد **لكل تيرمنال لوحده**، فلازم تكتبه في أي تيرمنال جديد.

---

## 6) تجربة الـ API في Swagger

| # | Endpoint | Body / ملاحظات |
|---|----------|----------------|
| 1 | `POST /accounts` | `{"loginIdentifier":"sara@test.com","role":"customer"}` ← خد `accountId` و`walletId` |
| 2 | `PATCH /accounts/{id}/verify` | بدون body |
| 3 | `POST /wallets/{id}/topup` | `{"amount":"1000.00","fundingMethod":"card"}` |
| 4 | `GET /billers` | خد `serviceId` بتاع ELECTROCO و AQUACO |
| 5 | `POST /payments/inquire` | `{"billerServiceId":"...","serviceInputs":{"meterNumber":"1001"}}` ← 350.00 + رسوم 2.50 |
| 6 | `POST /payments` | header: `Idempotency-Key: demo-pay-1` (أي قيمة) + الـ body تحت |
| 7 | `GET /wallets/{id}` | الرصيد المفروض **647.50** |
| 8 | `GET /notifications?paymentReference=...` | إشعارات الدفع |

body الدفع:
```json
{
  "initiatorAccountId": "ACCOUNT_ID",
  "payerWalletId": "WALLET_ID",
  "billerServiceId": "ELECTROCO_SERVICE_ID",
  "serviceInputs": { "meterNumber": "1001" },
  "amount": "350.00"
}
```

### سيناريو الفشل والـ refund

ادفع على **AQUACO** مبلغ `500.00` بـ `{"subscriberNumber":"W-100"}` (الفاتورة 200.00).
المفروض الدفع يفشل ويتعمل refund، والرصيد يرجع زي ما هو.
المسار الكامل في `GET /payments/{reference}/history`.

---

## 7) تشغيل الـ tests

### بدون قاعدة بيانات (أغلب الـ tests)

```powershell
npm run test:cov
```
الـ suites اللي محتاجة PostgreSQL (`wallet.pg.spec.ts` و`app.wiring.spec.ts`) بيتعملها skip.

### الـ tests كلها (مع PostgreSQL)

```powershell
cd C:\Users\Omar\.vscode\Paylink
$env:TEST_DATABASE_URL='postgresql://postgres:كلمة_السر@localhost:5432/paylink_test'
npm run test:cov
```

النتيجة المتوقعة:
```
Test Suites: 15 passed, 15 total
Tests:       56 passed, 56 total
```

> **تحذير:** `TEST_DATABASE_URL` لازم يشاور على database مخصصة للـ tests (`paylink_test`). الـ test بيعمل `DROP SCHEMA public CASCADE` فبيمسح كل الجداول. **متحطش فيه نفس `DATABASE_URL` بتاع الـ API.**

> لو شغّلت الـ tests على Neon وفشلت بـ `Exceeded timeout of 5000 ms`، ده بسبب بعد السيرفر. زوّد الـ timeout: `npm run test:cov -- --testTimeout=60000`، أو استخدم PostgreSQL محلي.

> سطور `The system cannot find the path specified.` اللي بتظهر أثناء الـ tests مش بتأثر على النتيجة.

---

## 8) مشاكل شائعة وحلولها

| المشكلة | السبب | الحل |
|---------|-------|------|
| `psql` is not recognized | مش في الـ PATH | استخدم المسار الكامل أو ضيفه للـ PATH (4.2) |
| `EADDRINUSE: address already in use :::3000` | نسخة تانية من الـ API شغالة | `Ctrl + C` في التيرمنال القديم، أو: `netstat -ano \| findstr :3000` ثم `taskkill /PID <رقم> /F`، أو `$env:PORT=3001` |
| `Could not read package.json` | واقف في فولدر غلط | `cd C:\Users\Omar\.vscode\Paylink` |
| `Missing script: "test::cov"` | غلطة كتابة | الصح `npm run test:cov` (نقطتين مرة واحدة) |
| الأوامر مش شغالة وبتطلع `paylink_test-#` | كتبت أوامر PowerShell جوه psql | اكتب `\r` ثم `\q` عشان تخرج من psql |
| الباسورد فيه `\` في آخره | كتبت `\` قبل علامة التنصيص في SQL | اكتب الباسورد من غير `\` وبحروف وأرقام بس |
| خطأ اتصال/SSL على Neon | `channel_binding` | امسح `&channel_binding=require` من الـ string |
| `POST /payments` بيرجع error أو Unknown | الـ mock billers واقفين | شغّل الـ 3 mocks (5.1) |
| الـ API مش لاقي الداتابيز | `DATABASE_URL` مش متحدد في التيرمنال ده | اكتبه في نفس التيرمنال |
| أول request بطيء على Neon | الـ database كانت suspended | طبيعي، بتصحى في ثواني |
| الجداول فاضية بعد تشغيل الـ tests على نفس الـ database | الـ tests بتمسح الـ schema | أعد `migrate.js` و`seed.js`، واستخدم database منفصلة للـ tests |

---

## 9) ملاحظات أمان

- **متحطش الـ connection string ولا الباسورد في أي ملف أو على GitHub.** استخدمهم كـ environment variables بس.
- لو باسورد Neon اتشاف عند حد: من نافذة **Connect** دوس **Reset password** وانسخ الـ string الجديد.
- بعد أي تعديل على `pg_hba.conf` للـ reset، **ارجعه لـ `scram-sha-256`** وأعد تشغيل الخدمة.
- باسورد PostgreSQL المحلي للتجربة بس، متستخدمهوش في أي حاجة أونلاين.
