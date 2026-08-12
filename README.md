# Painline

Painline scans daily discussions across Hacker News, GitHub, Product Hunt,
Stack Overflow, and Reddit. It extracts repeated pain points, generates five
startup ideas ordered from easiest to hardest to build, stores them in a dated
library, and emails the briefing to subscribed users.

## Included product flow

- Professional landing page with an inline email signup and sign-in flow
- Passwordless Supabase magic-link authentication
- Latest briefing shown on the landing page after sign-in
- Dashboard with the last 14 days of ideas and an interest toggle
- Library grouped by date with side-by-side idea cards
- Daily collection, AI processing, and email-delivery cron jobs
- Build difficulty, implementation scope, market demand, target audience, and
  source evidence for every generated idea
- Responsive HTML email delivered through Resend

## Services and API keys

| Service | Required | Purpose | Environment variables |
| --- | --- | --- | --- |
| Supabase | Yes | PostgreSQL, Auth, RLS, subscriptions | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` |
| Groq | One AI provider required | Primary pain-point extraction and idea generation | `GROQ_API_KEY`, optional `GROQ_MODEL` |
| Google Gemini | Optional fallback | AI fallback when Groq fails | `GEMINI_API_KEY`, optional `GEMINI_MODEL` |
| OpenRouter | Optional fallback | Final AI fallback | `OPENROUTER_API_KEY`, optional `OPENROUTER_MODEL` |
| Resend | Yes for email | Sends the daily briefing | `RESEND_API_KEY`, `RESEND_FROM_EMAIL` |
| Product Hunt | Yes while source is enabled | Product Hunt GraphQL collection | `PRODUCT_HUNT_TOKEN` |
| GitHub | Recommended | Higher GitHub API limits | `GITHUB_TOKEN` |
| Stack Exchange | Recommended | Higher Stack Overflow API quota | `STACK_EXCHANGE_API_KEY` |
| Hacker News | No key | Uses the public API | None |
| Reddit | No key in this implementation | Uses public JSON endpoints | None |
| Slack | Optional | Failed-cron alerts | `SLACK_CRON_ALERT_WEBHOOK_URL` |

Never expose `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, or provider API keys in
browser code. Add them only to `.env.local` and to the hosting provider's
server-side environment settings.

## Local setup

1. Install Node.js 20 or newer.
2. Install dependencies:

   ```bash
   npm install
   ```

3. Copy `.env.example` to `.env.local` and fill in the keys.
4. Create a Supabase project and run every SQL file in
   `supabase/migrations/` in filename order. With the Supabase CLI, link the
   project and run `supabase db push`.
5. In Supabase Authentication URL Configuration:
   - Set the Site URL to `http://localhost:3000` locally.
   - Add `http://localhost:3000/?intent=signup` and
     `http://localhost:3000/?intent=signin` as redirect URLs.
   - Add the matching production URLs before deployment.
6. Start the application:

   ```bash
   npm run dev
   ```

7. Open `http://localhost:3000`.

## Email configuration

Create a Resend account, verify a sending domain, and set
`RESEND_FROM_EMAIL` to an address on that domain. Resend's
`onboarding@resend.dev` sender is useful only for restricted development tests.
The send job emails every row in `public.users` where `subscribed = true` and
`email_frequency = 'daily'`.

## Daily schedule

`vercel.json` defines three UTC jobs:

1. `23:30` — `/api/cron/collect` gathers source posts.
2. `23:40` — `/api/cron/process` extracts pain points and generates five ideas.
3. `23:50` — `/api/cron/send` emails active subscribers.

Change these cron expressions to choose another global delivery time. Keep at
least several minutes between jobs. Vercel cron invokes these routes with
`Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET` is configured.
Per-user local-time delivery is not currently implemented; that would require
storing each user's timezone and running the send job more frequently.

For local testing, invoke each job in order with the same secret:

```bash
curl -H "Authorization: Bearer YOUR_CRON_SECRET" http://localhost:3000/api/cron/collect
curl -H "Authorization: Bearer YOUR_CRON_SECRET" http://localhost:3000/api/cron/process
curl -H "Authorization: Bearer YOUR_CRON_SECRET" http://localhost:3000/api/cron/send
```

## Deployment checklist

- Deploy the Next.js project to Vercel or another Node-compatible host.
- Add every production variable from `.env.example` to the host.
- Set `AUTH_REDIRECT_URL` to the production homepage URL.
- Add production magic-link redirect URLs in Supabase Auth.
- Apply all Supabase migrations, including the idea-assessment migration.
- Verify the Resend domain and sender.
- Confirm `/api/health` is healthy.
- Trigger the three cron routes manually once in order and inspect
  `public.cron_runs`.
- Create a real signup, confirm the magic link, and verify that the user row is
  subscribed before testing email delivery.

## Validation commands

```bash
npm run typecheck
npm test
npm run build
```
