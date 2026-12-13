# WayForward membership backend

This project now runs as a same-origin Node.js service and stores member records in SQLite. It serves the existing website and provides registration, email-code verification, sign-in by registered name plus email or phone, session sign-out, and QR membership verification.

## Local setup

Use Node.js 24 or newer. From this folder:

1. Install dependencies: `npm.cmd install`
2. Copy `.env.example` to `.env` with `Copy-Item .env.example .env`.
3. Generate a 32-byte encryption key and a separate app secret:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

4. Put the generated values in `DATA_ENCRYPTION_KEY` and `APP_SECRET` in `.env`.
5. For local testing, set `NODE_ENV=development` and `DEV_OTP=true` in `.env`. Start the server with `npm.cmd start` and open `http://127.0.0.1:3000`. Development verification codes appear in the server console. The server allows this only for a development environment bound to loopback.

To send real verification emails, set `DEV_OTP=false` and configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM`. Registration requires an email for verification. At sign-in, members may identify themselves by that email or their phone number; the one-time code is always sent to the registered email.

Run the backend tests with `npm.cmd test`.

## Data and deployment notes

- National ID, email, and phone values are encrypted with AES-256-GCM in the SQLite database. Keyed digests support duplicate detection and account lookup; the original values are never returned by the API.
- Verification codes expire after 10 minutes, allow at most five attempts, and are rate-limited. Session cookies are HTTP-only and same-site; production cookies require HTTPS.
- QR links expose only a random, unguessable verification token. The public verification response contains the member's name, membership number, constituency, ward, and active status, but not their ID, email, or phone.
- Back up the database and keep both secrets outside source control. Losing the encryption key prevents recovery of encrypted ID values.
- Before collecting real data, deploy behind HTTPS, configure SMTP, restrict database and secret access, and publish WayForward's privacy notice, retention policy, and member-contact process in line with applicable Kenyan data-protection requirements. Development OTP mode is not safe for production.
