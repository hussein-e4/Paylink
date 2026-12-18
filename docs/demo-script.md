# PayLink — 8-Minute Demo Video Script & Runner Guide

## A. Before Recording: Register Self-Hosted Runner (for CI/CD Local Deploy on `main`)

1. Open your GitHub repo -> **Settings -> Actions -> Runners -> New self-hosted runner**.
2. Choose **Windows (x64)** and run the 4 PowerShell commands GitHub shows (download, extract, `./config.cmd`, `./run.cmd`).
3. Keep Docker Desktop running on your machine so you can trigger **Actions → Local Self-Hosted Deploy → Run workflow** (`.github/workflows/deploy-local.yml`) or run `node scripts/deploy-local.mjs` directly on your laptop.

---

## B. Demo Video Script (Target: ~7–8 Minutes)

### Part 1 — Start Stack & Health Check (0:00 – 1:15)
Show the running stack (either Docker Compose or local Node.js + PostgreSQL without Docker — see `docs/run-without-docker.md`), then open Swagger at `http://localhost:3000/api`:
```powershell
# With Docker:
docker compose ps
# Without Docker (4 terminals: 3 mocks + app):
#   node mocks/electroco.mjs
#   node mocks/aquaco.mjs
#   node mocks/topupnet.mjs
#   $env:DATABASE_URL='postgresql://postgres:YOUR_PASSWORD@localhost:5432/paylink_db'; npm run start:dev

Invoke-RestMethod http://localhost:3000/health
```

### Part 2 — Pay a Bill Through ElectroCo v2 Mock (1:15 – 3:30)
Run these in PowerShell to register a customer, upgrade to `verified`, top up `1000.00 EGP`, inquire a bill, pay `350.00 EGP` (signed ElectroCo v2 request in piasters), and show balance + notifications:

```powershell
$acct = Invoke-RestMethod -Method Post http://localhost:3000/accounts -ContentType 'application/json' -Body '{"loginIdentifier":"sara.demo@paylink.eg","role":"customer"}'
$acct

Invoke-RestMethod -Method Patch "http://localhost:3000/accounts/$($acct.accountId)/verify"

Invoke-RestMethod -Method Post "http://localhost:3000/wallets/$($acct.walletId)/topup" -ContentType 'application/json' -Body '{"amount":"1000.00","fundingMethod":"card"}'

$billers = Invoke-RestMethod http://localhost:3000/billers
$electro = ($billers | Where-Object billerCode -eq 'ELECTROCO').serviceId
$aqua    = ($billers | Where-Object billerCode -eq 'AQUACO').serviceId

# Inquiry (shows 350.00 + 2.50 fee = 352.50)
Invoke-RestMethod -Method Post http://localhost:3000/payments/inquire -ContentType 'application/json' -Body "{`"billerServiceId`":`"$electro`",`"serviceInputs`":{`"meterNumber`":`"1001`"}}"

# Pay bill (idempotent)
$paid = Invoke-RestMethod -Method Post http://localhost:3000/payments -Headers @{'Idempotency-Key'='demo-pay-1'} -ContentType 'application/json' -Body "{`"initiatorAccountId`":`"$($acct.accountId)`",`"payerWalletId`":`"$($acct.walletId)`",`"billerServiceId`":`"$electro`",`"serviceInputs`":{`"meterNumber`":`"1001`"},`"amount`":`"350.00`"}"
$paid

# Show wallet balance (647.50) and SMS + Push notifications produced via Redis worker
Invoke-RestMethod "http://localhost:3000/wallets/$($acct.walletId)"
Invoke-RestMethod "http://localhost:3000/notifications?paymentReference=$($paid.reference)"
```

### Part 3 — Failed Payment Refund & Clear Reason (3:30 – 5:30)
Pay **AquaCo** `500.00 EGP` when the water bill is `200.00 EGP` (AquaCo refuses with code `51` -> `Failed -> Refunded`, hold released back to `647.50 EGP`, SMS explains why):

```powershell
$failed = Invoke-RestMethod -Method Post http://localhost:3000/payments -Headers @{'Idempotency-Key'='demo-fail-1'} -ContentType 'application/json' -Body "{`"initiatorAccountId`":`"$($acct.accountId)`",`"payerWalletId`":`"$($acct.walletId)`",`"billerServiceId`":`"$aqua`",`"serviceInputs`":{`"subscriberNumber`":`"W-100`"},`"amount`":`"500.00`"}"
$failed

# Show full status history (Initiated -> FundsHeld -> SentToBiller -> Failed -> Refunded)
Invoke-RestMethod "http://localhost:3000/payments/$($failed.reference)/history"

# Balance is untouched at 647.50 available, 0.00 held
Invoke-RestMethod "http://localhost:3000/wallets/$($acct.walletId)"
```

### Part 4 — Pipeline & Local Deploy / Rollback (5:30 – 8:00)
1. Open **GitHub Actions** in browser: show green `build-lint-test` (with Postgres & coverage summary), `docker`, and `deploy-local` on `main`.
2. Show `scripts/deploy-local.mjs` and run `node scripts/rollback.mjs` (or show `docker compose logs worker`) to demonstrate health check & rollback capability.
