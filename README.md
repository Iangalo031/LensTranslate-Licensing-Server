# LensTranslate Production Licensing Server + Admin

This project turns the LensTranslate local-test licensing flow into a real HTTPS service with:

- server-side Lingvanex API key (never shipped in the desktop app)
- verified-email public free trials at `/trial`
- license activation and short-lived device tokens
- two-device enforcement by default
- lifetime trial allowance plus monthly paid quota tracking
- per-device rate limiting
- device revoke / revoke-all
- owner admin panel at `/admin`
- manual 1-month free access, lifetime free access, or custom expiry
- plan/device/quota overrides
- suspend/reactivate controls
- usage reset
- license key rotation
- encrypted recoverable license keys for owner resend
- Lemon Squeezy subscription webhook sync
- optional Resend email delivery of license keys
- audit trail for admin actions

## 1. Create the Neon database

Open the Neon SQL editor and run these files in this exact order:

1. `sql/001_init.sql`
2. `sql/20261008_trial_budget_guard.sql`
3. `sql/20261008_verified_trial_enrollment.sql`

The second migration adds the seven-day expiry, lifetime trial counter, and monthly shared trial spending pool. The third adds verified-email enrollment and the one-trial-per-device guard. Run all three before deploying this revision.

## 2. Configure environment variables

Copy `.env.example` to `.env.local` for local development. In Netlify, add the same values under Site configuration -> Environment variables.

Required:

- `DATABASE_URL`
- `DEVICE_TOKEN_SECRET`
- `DEVICE_HASH_PEPPER`
- `LICENSE_HASH_PEPPER`
- `LICENSE_ENCRYPTION_KEY` (exactly 32 random bytes encoded as base64)
- `LINGVANEX_API_KEY`
- `ADMIN_EMAIL`
- `ADMIN_PASSWORD_HASH`
- `ADMIN_SESSION_SECRET`
- `PUBLIC_APP_URL` — production URL of this service, for example `https://lenstranslate.netlify.app`
- `LENS_FREE_TRIAL_POOL_MONTHLY_CHARACTERS` — set to `4000000` for the agreed ~$20/month free-trial provider cap

Recommended:

- `TRIAL_TOKEN_PEPPER` — a separate random secret for trial-email links. If omitted, the existing `LICENSE_HASH_PEPPER` remains the safe fallback.

Generate a password hash after `npm install`:

```powershell
npm run hash-admin-password -- "YOUR STRONG ADMIN PASSWORD"
```

Generate all server secrets in one command:

```powershell
npm run generate-secrets
```

Copy the generated values into Netlify environment variables. Keep them private and do not put them in the desktop app.

## 3. Local run

```powershell
npm install
npm run dev
```

Open:

- `http://localhost:3000/admin`
- `http://localhost:3000/health`

## 4. Deploy to Netlify

Create a new Netlify site from this folder/repository and add the environment variables. Netlify's Next.js runtime will publish the route handlers.

After deploy, verify:

- `https://YOUR-SERVICE.netlify.app/health`
- `https://YOUR-SERVICE.netlify.app/admin`

Do not put the Lingvanex API key in the desktop project.

## 5. Configure Lemon Squeezy

Create a webhook whose callback URL is:

`https://YOUR-SERVICE.netlify.app/api/webhooks/lemonsqueezy`

Use a strong webhook signing secret and place the same value in `LEMONSQUEEZY_WEBHOOK_SECRET`.

Recommended subscription events:

- `subscription_created`
- `subscription_updated`
- `subscription_cancelled`
- `subscription_resumed`
- `subscription_expired`
- `subscription_paused`
- `subscription_unpaused`

Set these variant IDs so the webhook can map purchases to LensTranslate plans:

- `LEMONSQUEEZY_VARIANT_PRO_MONTHLY`
- `LEMONSQUEEZY_VARIANT_POWER_MONTHLY`
- `LEMONSQUEEZY_VARIANT_PRO_ANNUAL`
- `LEMONSQUEEZY_VARIANT_POWER_ANNUAL`

The launch offer is:

- **Free Trial:** 10,000 source characters total, valid for 7 days, 1 device, after email verification.
- **Pro:** 1,000,000 source characters/month, 2 devices, sold at $10/month.
- **Verified early-access / reviewer / referral:** 30,000 source characters total, valid for 7 days, 1 device. Create this only from the owner admin panel.

The 250k Pro variant remains mapped only so existing legacy subscriptions continue working. Do not attach a new public checkout to it.

## 6. Email delivery

Set:

- `RESEND_API_KEY`
- `LICENSE_FROM_EMAIL`

The public free-trial flow requires these two variables so it can verify email ownership:

- `RESEND_API_KEY`
- `LICENSE_FROM_EMAIL`

The same sender is used to email paid license keys. If paid-license delivery fails, the encrypted key remains recoverable in the owner system and the admin panel can use **Resend key email** later.

## 7. Admin panel behavior

From `/admin`, you can:

- search customers by email/name/key ending
- create a standard 10k trial or a manually verified 30k trial
- choose 1 month free, lifetime free, or manually active access
- change Pro/annual/trial plan
- override paid monthly usage, or choose 10k/30k for a trial
- override device limit
- suspend a license
- add internal notes
- reset current-month usage
- revoke one or all devices
- rotate the license key
- resend the license key email
- review recent admin actions

**Lifetime free does not mean unlimited Lingvanex usage.** It means no subscription expiry; the selected paid plan's monthly character limit still applies unless you set a character override. Trial licenses always retain their seven-day expiry.

## Public free-trial flow

1. The visitor opens `/trial` and enters an email address.
2. The server sends a one-time link that expires after 30 minutes.
3. After the visitor confirms the link, the server creates a one-device, 10k / seven-day license and shows/sends the key.
4. The same verified email cannot receive another free trial. A Windows device used by one free trial cannot activate another free-trial key.
5. The app reserves free usage atomically against both the user's total allowance and the global monthly trial pool. If Lingvanex fails, that reservation is refunded.

The public request API never accepts a 30k value. Give that upgrade only through the owner admin panel after manually verifying an early-access user, reviewer, or referral.

## 8. Desktop production switch

After the service is deployed, put the included `desktop_patch` folder directly inside your `LensTranslate-Windows2` source folder and run:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\desktop_patch\APPLY_PRODUCTION_GATEWAY.ps1 -Url "https://YOUR-SERVICE.netlify.app"
```

Then rebuild the Windows app.

The desktop will use the public HTTPS gateway automatically. For development you can still temporarily override it in a PowerShell session:

```powershell
$env:LENS_TRANSLATE_GATEWAY_URL = "http://127.0.0.1:8787"
```

## Desktop API contract implemented

- `POST /v1/licenses/activate`
- `POST /v1/licenses/deactivate`
- `POST /v1/translate`

This matches the current LensTranslate Windows client contract, including bearer device tokens and the license status payload returned after translation.

## Security notes

- License lookup uses a peppered SHA-256 hash.
- Device IDs are hashed again server-side with a separate pepper.
- Recoverable license keys are AES-256-GCM encrypted at rest.
- Admin password is scrypt-hashed and never stored plaintext.
- Admin session is an HMAC-signed HttpOnly SameSite=Strict cookie.
- Lemon Squeezy webhooks are verified using `X-Signature` HMAC-SHA256 before processing.
- Webhook bodies are de-duplicated by a deterministic hash.
- Source/translated text is not stored in Neon.
- Trial and paid usage are reserved atomically before Lingvanex is called, then fully refunded if Lingvanex fails or returns an incomplete result.
