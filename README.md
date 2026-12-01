# PocketPilot

PocketPilot is an offline-first personal finance tracker for people paid on irregular schedules. It organizes spending around the time between two allowance payments, so the balance answers a practical question: how much is available until the next payment?

[Open the live application](https://pocket-pilot-3fm.pages.dev/)

![PocketPilot desktop dashboard with a synthetic Test Mode ledger](screenshots/dashboard.png)

## Features

- Start and close allowance cycles on your own schedule. Track expenses, extra funds, and savings goals. Carry a surplus or deficit into the next cycle and optionally set aside a share of new allowances.
- Compare spending by category, week, and cycle. Archive books and use Individual or Family Mode with optional member and payment-method labels.
- Export Excel reports and CSVs, or back up and restore a ledger as JSON.
- Install the PWA and work offline. Guest and Test Mode have separate browser storage. Try simulated dates and transactions in Test Mode.
- Connect a Supabase project for email/password or Google sign-in and account sync across devices. This repository starts in guest mode.

## Screenshots

The screenshots use a synthetic Test Mode ledger.

| Screen | What it shows |
| --- | --- |
| [Desktop dashboard](screenshots/dashboard.png) | Spendable balance, allowance-cycle progress, and savings |
| [Mobile dashboard](screenshots/mobile.png) | Responsive navigation and the balance at a glance |
| [Spending analytics](screenshots/analytics.png) | Daily, category, and cycle comparisons |

## Tech stack and architecture

| Area | Implementation |
| --- | --- |
| Frontend | Vanilla JavaScript modules, HTML, and CSS. The service worker caches the app shell for offline use. |
| Ledger and reports | `finance.js` handles cycle calculations, `ledger-model.js` manages books and attribution, and `reports.js` and `excel-report.js` generate reports. Excel export uses the bundled ExcelJS browser build. |
| Browser storage | Guest, Test Mode, and each account have distinct local storage keys. Signed-in edits are saved locally first and queued for sync. |
| Authentication and sync | Supabase Auth uses PKCE. PostgreSQL row-level security limits ledger reads to the owner. Save RPCs check the authenticated owner and expected revision. When two devices edit the same revision, the app keeps the local edit and offers a conflict recovery path. |
| Testing and packaging | Node’s built-in test runner covers calculations, backup validation, account transitions, sync, exports, and the PWA. The production build copies an explicit runtime allowlist to `dist/`. |

## Run locally

Install Node.js 22 or newer and Python 3. From this directory, run:

```sh
npm test
npm run build
python -m http.server 8765 --bind 127.0.0.1 --directory dist
```

Open [PocketPilot on localhost](http://127.0.0.1:8765/). No `npm install` is required. On Windows, `py` can replace `python`, or you can run `start-pocketpilot.bat` after installing Node.js and Python. Serve the generated `dist/` directory over HTTP on loopback for development or HTTPS for a hosted instance.

## Enable account synchronization

1. Create your own Supabase project. Apply [001_cloud_ledger.sql](supabase/migrations/001_cloud_ledger.sql), then [002_books.sql](supabase/migrations/002_books.sql) in SQL Editor. Use a fresh project for the initial setup.
2. In [index.html](index.html), set `pocketpilot-supabase-url` to your HTTPS project origin and `pocketpilot-supabase-key` to its `sb_publishable_…` key. Add that exact origin to the existing `connect-src 'self'` directive. The build checks that the key is publishable and that the content security policy allows only the app’s own origin and the configured project. Keep privileged database credentials, service-role keys, and provider secrets out of browser files and Git. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)
3. Under **Authentication → URL Configuration**, set the Site URL to your app URL and allowlist its exact callback URL, including the trailing slash. Allowlist `http://127.0.0.1:8765/` if testing locally. For email/password auth, enable email confirmation and use email templates with the standard confirmation URL. Open confirmation and recovery links in the same browser profile and app origin that started the flow. Configure your own SMTP delivery when needed. [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) · [SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp)
4. For Google sign-in, enable Google in Supabase Auth and configure a Google Web application OAuth client. In Google Cloud, authorize your app origin and use the provider callback URL shown in your Supabase Google settings. Enter the client secret in the Supabase dashboard. [Google sign-in setup](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
5. Rebuild and verify sign-in and sync with disposable accounts and synthetic records. For an already installed PWA, bump `VERSION` in `sw.js` when changing the configuration or another cached asset, then apply the offered update.

The bundled libraries and fonts include their license notices in `vendor/` and `fonts/`.
