# Palace

Palace is a personal, browser-based, Markdown-first note workspace. V1 focuses on quick capture, dependable autosave, folders and tags, searchable notes, `[[wikilinks]]` with backlinks, and portable Markdown exports.

## Stack

- Next.js App Router, React, TypeScript, and Tailwind CSS
- PostgreSQL with Prisma migrations
- Auth.js credentials authentication (email and password)
- Zod validation, `react-markdown`/`remark-gfm`, JSZip, and Vitest

## Requirements

- Node.js 20.9 or newer
- npm
- PostgreSQL 14 or newer

Copy `.env.example` to `.env` and configure:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string for the app (use Neon’s pooled URL in serverless deployments) |
| `DIRECT_URL` | Direct PostgreSQL connection string for Prisma migrations |
| `AUTH_SECRET` | Random secret used to sign Auth.js sessions |
| `AUTH_URL` | App base URL, normally `http://localhost:3000` |

Generate a secret with `openssl rand -base64 32`. Keep `.env` private.

## Local development

```sh
npm install
npx prisma migrate dev
npm run dev
```

Open <http://localhost:3000>, create an account, and sign in. Accounts are private to this installation; registration does not send email.

## Commands

```sh
npm run lint       # ESLint
npm run typecheck  # TypeScript
npm test           # Unit tests
npm run build      # Production build
```

Prisma commands:

```sh
npx prisma migrate dev --name init
npx prisma generate
npx prisma studio
```

## Deploying to Vercel with Neon

1. Add `DATABASE_URL` and `DIRECT_URL` to Vercel's Production environment variables. Use Neon’s pooled connection string (hostname contains `-pooler`) for `DATABASE_URL`, and its direct connection string for `DIRECT_URL`.
2. Add `AUTH_SECRET` and set `AUTH_URL` to the deployed app's canonical HTTPS URL.
3. Before the first deployment, apply the committed migrations to the production Neon database from a trusted local terminal with the production URLs in `.env`:

   ```sh
   npm run db:deploy
   ```

   This runs `prisma migrate deploy`; do not use `prisma migrate dev` against production. The Neon SQL editor is not a substitute for Prisma's migration command because Prisma also records applied migrations.
4. Import the repository in Vercel and deploy with the default `npm run build` command.
5. For Vercel Preview deployments, use a separate Neon branch/database and set Preview-scoped `DATABASE_URL` and `DIRECT_URL` values. Avoid running preview migrations against the production database.

Run `npm run db:deploy` again after deploying each future schema migration, targeting the appropriate database. The Vercel build intentionally does not migrate the database automatically.

## Security / bot protection

Registration is public, so sign-up and sign-in are hardened against bots and credential stuffing:

- **Rate limits** are counted in Postgres (`RateLimitBucket`, created by the migrations), so they hold across Vercel's serverless instances without Redis. Budgets live in `src/lib/rate-limit.ts`; the `RateLimiter` interface allows swapping in Upstash Redis later. Expired rows are cleaned up opportunistically.
- **Sign-in:** limits per IP, a progressive lockout (15 minutes, 1 hour, then 24 hours) keyed on the email **and** the client IP, so nobody can lock another person out of their account, generic error messages, and constant-time handling of unknown emails. Repeated failures for one email from any IP require a Turnstile challenge; without Turnstile, an account-wide backstop (100 failures per 24 hours) stops distributed guessing.
- **Registration:** same-origin only, limits per IP, a honeypot field, a minimum form-fill time (HMAC-signed with `AUTH_SECRET`), a password policy (at least 10 characters, not common, not containing the email), a [Have I Been Pwned](https://haveibeenpwned.com/API/v3#PwnedPasswords) breach check that only ever sends the first 5 characters of the password's SHA-1 hash (fails open; `PASSWORD_BREACH_CHECK=off` disables it), and identical responses whether or not an email is already registered.
- **Browser headers:** pages get a per-request nonce-based Content-Security-Policy (`src/proxy.ts`) that blocks injected scripts and framing; every response sets `X-Frame-Options`, `nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy`, `Cross-Origin-Opener-Policy` and, in production, HSTS (`src/lib/security-headers.ts`).
- **API:** at most 20 invalid tokens per IP per 15 minutes (checked before any database lookup), per-account, per-token and per-IP request budgets, plus note/folder quotas per account. See [docs/api.md](docs/api.md#rate-limiting).

Client IPs come from `x-forwarded-for` (first hop) or `x-real-ip`, which are trusted only on Vercel (where the edge overwrites them). If you self-host behind a proxy that overwrites these headers, set `TRUST_PROXY_HEADERS=true`. Otherwise, all clients share one IP bucket.

### Cloudflare Turnstile (optional)

1. In the Cloudflare dashboard, open **Turnstile**, add a widget for your domain (Managed mode), and copy the site key and the secret key.
2. Set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` in Vercel (or `.env` locally), then redeploy. The site key is embedded at build time.
3. With both keys set, registration always requires the challenge. Sign-in requires it only after repeated failures for that IP or email. Without the keys, Turnstile is skipped.

## Documentation

- [Changelog](CHANGELOG.md)
- [Performance audit](doc/PERFORMANCE_AUDIT.md)
- [V1 roadmap](doc/palace-v1-roadmap.md)
