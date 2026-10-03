# LensTranslate Production Licensing Server + Admin

This project turns the LensTranslate local-test licensing flow into a real HTTPS service with:

- server-side Lingvanex API key (never shipped in the desktop app)
- license activation and short-lived device tokens
- two-device enforcement by default
- monthly character quota tracking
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

Open the Neon SQL editor and run:

`sql/001_init.sql`

This creates customers, licenses, devices, usage, webhook event, rate-limit and audit tables, plus an atomic device-activation function.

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

The current seeded plan quotas mirror the current LensTranslate website:

- Pro: 250,000 source characters/month, 2 devices
- Power: 1,000,000 source characters/month, 2 devices
- Annual Pro: 250,000/month, 2 devices
- Annual Power: 1,000,000/month, 2 devices
- Trial: 25,000, 1 device

## 6. Optional automatic license email

Set:

- `RESEND_API_KEY`
- `LICENSE_FROM_EMAIL`

When a new paid subscription webhook creates a LensTranslate license, the service emails the generated key. If email is not configured or fails, the encrypted key remains recoverable in the owner system and the admin panel can use **Resend key email** later.

## 7. Admin panel behavior

From `/admin`, you can:

- search customers by email/name/key ending
- create a manual license
- choose 1 month free, lifetime free, or manually active access
- change Pro/Power/annual/trial plan
- override monthly character allowance
- override device limit
- suspend a license
- add internal notes
- reset current-month usage
- revoke one or all devices
- rotate the license key
- resend the license key email
- review recent admin actions

**Lifetime free does not mean unlimited Lingvanex usage.** It means no subscription expiry; the selected plan's monthly character limit still applies unless you set a character override.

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
- Usage is only added after a successful Lingvanex response.
