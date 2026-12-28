# Southern Business Club website

Public site and officer admin console for the Southern Business Club at
Southern Adventist University. Next.js (App Router) + TypeScript, Supabase
(Postgres, Auth, RLS), deployed on Vercel.

See `design-reference/README.md` for the original design spec this was built
from — tokens, copy, data model, and business rules (dues are $10 cash, never
collected online; only `@southern.edu` emails can sign up; unpublished events
stay hidden from the public).

## Local setup

```bash
npm install
cp .env.local.example .env.local   # fill in your Supabase project's values
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Without a configured Supabase project, the site still runs — public pages
render, and every auth-dependent action (Join, Log in, Claim, Admin) shows a
"hasn't connected yet" message instead of crashing.

## Supabase

Schema, RLS policies, and seed data live in `supabase/migrations/` and
`supabase/seed.sql`. Apply them in order through the Supabase SQL Editor (or
the Supabase CLI once it's set up) against a new project.

Three Auth settings matter:
- **Confirm email** (Authentication → Providers → Email) must stay **on** —
  the signup flow depends on it to prevent someone creating an account with
  an email they don't control.
- **Custom SMTP** (Project Settings → Authentication → SMTP Settings) is
  required for real email delivery — Supabase's default sender is heavily
  rate-limited and not meant for production. This project uses
  [Resend](https://resend.com), sending from `saubusinessclub.com` (verified
  domain — DNS records live at Cloudflare). Without a verified domain,
  Resend's sandbox can only email the Resend account's own address, which
  blocks real signups entirely.
- **Confirm signup email template** (Authentication → Email Templates) must
  link to this app, not to the raw Supabase project URL. Supabase's default
  `{{ .ConfirmationURL }}` points at `<project-ref>.supabase.co/auth/v1/verify`
  — a domain that doesn't match the `saubusinessclub.com` sender, which looks
  like phishing to institutional mail security and gets the message silently
  dropped after acceptance (why Resend shows "Delivered" for emails officers
  never received). It's also an auto-verifying `GET` link, so email security
  scanners that pre-fetch links consume the one-time token before the real
  recipient ever clicks it. The template's link must instead point at
  `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup` —
  `src/app/auth/confirm/` is a page, not a route handler, and only calls
  `verifyOtp` when the visitor clicks "Confirm my account," so a scanner
  loading the page can't burn the token. No Redirect URLs change is needed
  for this: `verifyOtp` posts the token straight to Supabase from the
  browser and returns JSON, it never goes through GoTrue's redirecting
  `/verify` endpoint, so that allow list is never consulted.

### Bootstrapping the first officer

There's no self-service way to become an officer (by design — it's a
security boundary, not an oversight). To promote the very first one:

1. Sign up through `/join` with a real `@southern.edu` email.
2. Confirm the email (or, if email delivery isn't working yet, use
   Supabase's dashboard **Authentication → Users → Add User** with
   "Auto Confirm" checked instead).
3. In the SQL Editor:
   ```sql
   insert into public.members (user_id, first_name, last_name, email, member_since, position_key)
   select id, 'First', 'Last', email, '2026', 'president'
   from auth.users
   where email = 'their-email@southern.edu';
   ```

(`position_key` is a role from `officer_positions`; the officer's title is
filled in from it.) Every officer after that is given a role by the President
or a Vice President in `/admin` → Roster — no database access needed.

## Leadership feedback

Officers review the President and VPs at `/account/leadership-feedback`
(linked from My Account, officers only). All rules — who reviews whom, one
submission each, results only after a round closes with 3+ responses — are
enforced in the database (`supabase/migrations/20261228*`).

**Roles** live in `/admin`. The President and Vice Presidents add, rename
and remove roles in the Roles tab (including which roles report to which —
that's how the two Vice Presidents are told apart) and choose who holds each
one in the Roster tab. Every role has a stable key, and leadership feedback,
leader access and who reviews whom all follow the key, never the title, so
a rename changes nothing else. A new title shows on an open round's forms at
once; closed rounds keep the title the person had. Every change is logged.

**When officers change** (e.g. each new school year): in Roster, give each
new officer their role and set the outgoing ones to "Not an officer". If the
structure changes — a new title, a different role reporting to each Vice
President — change it in Roles first. Then check the review pairs on the
Leadership feedback page. Someone must always hold a leader role; the
database refuses a change through the site that would leave nobody.

**Questions and reviewers** are edited by the President and VPs on the
Leadership feedback page, which also shows them every leader's form exactly
as reviewers see it (view-only) and a log of who changed what. An edit
updates the open round only until its first response, then waits for the
next round. Results always need 3 responses, and nobody reviews themselves.
Past results stay with the person reviewed, whatever their position later.

**Setup, once per Supabase project:** apply the migrations in order. pg_cron
must be enabled (Database → Extensions); it runs `feedback_tick` every 5
minutes to open rounds and scramble closed ones, and a nightly vacuum.

**Turning on email (not done yet).** Nothing sends email on its own: no job
calls `/api/feedback/cron`, and that route sends only with
`FEEDBACK_CRON_SECRET`, `RESEND_API_KEY` and `FEEDBACK_EMAIL_MODE=live`
all set in Vercel. To turn it on: set those three, enable pg_net, store the
route URL and the same secret in Vault as `feedback_cron_url` and
`feedback_cron_secret`, then schedule:

```sql
select cron.schedule('feedback-emails', '*/10 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'feedback_cron_url'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'feedback_cron_secret')),
    body := '{}'::jsonb);
$$);
```

**What can still identify a reviewer.** Responses carry no reviewer id or
timestamp, and every submit and every round close rewrites the round's
responses and assignments in random order, so `xmin` and row order no longer
link a response to whoever wrote it. Someone with database or Supabase
account access — currently Andrew, the site's database admin — could still use:
- the submitted flags, read repeatedly while a round is open (for example,
  the first response about a leader belongs to the only person marked
  submitted for them);
- Postgres WAL, backups and point-in-time recovery, which record each insert
  as it happened;
- old row versions on disk until the nightly `vacuum full`, and freed disk
  blocks after that;
- Supabase API request logs, which show which login called
  `submit_leader_feedback` and when (but not what they sent);
- the email log and Resend, which show who got the 3-day reminder (who hadn't
  submitted yet);
- a round that closes early, whose closing time is the last submission's time.

Leaders see none of this. In the app they get only averages and shuffled
written answers, and only about themselves.

## Deployment

Live at [saubusinessclub.com](https://www.saubusinessclub.com), hosted on
Vercel, auto-deploying from the `main` branch. Required environment
variables (set in Vercel's Project Settings → Environment Variables,
matching `.env.local`):

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

Domain is registered at Cloudflare; email sends through Resend using
`saubusinessclub.com` as a verified sending domain. All of these — GitHub,
Vercel, Supabase, Resend, Cloudflare — are under accounts tied to
`businessclub@southern.edu`, not any individual officer's personal account,
so none of it depends on one person staying involved.

## Making changes

**Content and club data — events, dues, officer roles, member records** —
never need a code change. Everything in `/admin` takes effect immediately,
live, with no deploy involved.

**Actual code changes** go through Vercel's normal deploy pipeline: edit
locally, test with `npm run dev`, then commit and push via
[GitHub Desktop](https://desktop.github.com) (no git command line needed).
Every push to `main` deploys to the live site **immediately** — there's no
review gate by default.

For anything beyond a trivial fix, don't push straight to `main`. Instead:

1. Create a new branch in GitHub Desktop ("New Branch") instead of
   committing on `main`.
2. Push that branch — Vercel automatically builds a separate **Preview**
   deployment for it, at its own throwaway URL, leaving the live site
   untouched.
3. Check the preview looks right, then open a Pull Request on GitHub and
   merge it into `main` to actually go live.

This costs a few extra minutes and means a mistake gets caught on a preview
link instead of in front of real members.
