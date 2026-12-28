#!/bin/zsh
# Runs the site on this Mac against the TEST Supabase project, for previews.
# Never uses the live database: it refuses to start if the test URL matches
# .env.local's. Email can't be sent: no Resend key, and email mode is off.
#
#   scripts/preview-with-test-db.sh          → http://localhost:3100
set -euo pipefail
cd "$(dirname "$0")/.."

eval "$(node -e '
const fs = require("fs");
const read = (f) => fs.existsSync(f) ? Object.fromEntries(fs.readFileSync(f, "utf8").split("\n")
  .map((l) => l.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()])) : {};
const t = read(".env.test.local"), live = read(".env.local");
if (!t.TEST_SUPABASE_URL) { console.error("Missing .env.test.local"); process.exit(1); }
if (t.TEST_SUPABASE_URL === live.NEXT_PUBLIC_SUPABASE_URL) { console.error("Test URL matches live. Refusing."); process.exit(1); }
const out = {
  NEXT_PUBLIC_SUPABASE_URL: t.TEST_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: t.TEST_SUPABASE_ANON_KEY,
  SUPABASE_SERVICE_ROLE_KEY: t.TEST_SUPABASE_SERVICE_ROLE_KEY,
};
for (const [k, v] of Object.entries(out)) console.log(`export ${k}=${JSON.stringify(v)}`);
')"
unset RESEND_API_KEY FEEDBACK_EMAIL_MODE FEEDBACK_CRON_SECRET

npx next build
exec npx next start -p 3100
