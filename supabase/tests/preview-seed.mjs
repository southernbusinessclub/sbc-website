// Sets up the TEST project for JV's preview: sample officers in every role, a
// finished round with results about the President, and an open round to try.
// Writes the sign-ins to .env.preview-logins.local (gitignored). Re-running
// resets the passwords and starts a fresh open round. Never sends email:
// accounts are confirmed directly.
//
//   node --env-file=.env.test.local supabase/tests/preview-seed.mjs

import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const URL_ = process.env.TEST_SUPABASE_URL;
const ANON = process.env.TEST_SUPABASE_ANON_KEY;
if (!URL_ || !ANON || !process.env.TEST_SUPABASE_SERVICE_ROLE_KEY) throw new Error("Run with --env-file=.env.test.local");
if (process.env.NEXT_PUBLIC_SUPABASE_URL && URL_ === process.env.NEXT_PUBLIC_SUPABASE_URL) {
  throw new Error("TEST_SUPABASE_URL matches the live project URL. Refusing to run.");
}
const svc = createClient(URL_, process.env.TEST_SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

const PEOPLE = [
  ["president", "JV", "President"],
  ["vp_events_development", "Cody", "Vice President"],
  ["vp_treasurer_marketing", "Andrew", "Vice President"],
  ["secretary", "Bella", "Secretary"],
  ["events", "Brooke", "Events Coordinator"],
  ["development", "Steve", "Development Coordinator"],
  ["treasurer", "Sarah", "Treasurer"],
  ["marketing", "Nathan", "Marketing Director"],
];

// Roles come from members.position_key: only the preview accounts hold one.
{
  const { error } = await svc.from("members").update({ position_key: null }).not("position_key", "is", null);
  if (error) throw error;
}
const password = () => randomBytes(9).toString("base64url");

const { data: list } = await svc.auth.admin.listUsers({ perPage: 1000 });
const people = {};
for (const [role, first, label] of PEOPLE) {
  const email = `sbc-preview-${role.replaceAll("_", "-")}@southern.edu`;
  const pw = password();
  let user = list.users.find((u) => u.email === email);
  if (user) {
    const { error } = await svc.auth.admin.updateUserById(user.id, { password: pw });
    if (error) throw error;
  } else {
    const { data, error } = await svc.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error) throw error;
    user = data.user;
  }
  let { data: member } = await svc.from("members").select("id").eq("email", email).maybeSingle();
  if (member) {
    const { error } = await svc.from("members").update({ position_key: role }).eq("id", member.id);
    if (error) throw error;
  } else {
    const { data, error } = await svc
      .from("members")
      .insert({ user_id: user.id, first_name: first, last_name: "(Preview)", email, member_since: "2025", position_key: role, major: "Business", standing: "Senior" })
      .select("id")
      .single();
    if (error) throw error;
    member = data;
  }
  const db = createClient(URL_, ANON, { auth: { persistSession: false } });
  const { error: signInErr } = await db.auth.signInWithPassword({ email, password: pw });
  if (signInErr) throw signInErr;
  people[role] = { first, label, email, pw, memberId: member.id, db };
}

// Close whatever is open (an earlier preview or test run) so a new round can start.
const { error: closeErr } = await svc
  .from("feedback_rounds")
  .update({ closes_at: new Date().toISOString() })
  .lte("opens_at", new Date().toISOString())
  .gt("closes_at", new Date().toISOString());
if (closeErr) throw closeErr;

async function openRound() {
  const { error } = await people.vp_events_development.db.rpc("open_extra_feedback_round");
  if (error) throw error;
}

// A finished round, so the President and VPs see real-looking results.
const SAMPLE = {
  keep: [
    "Agendas go out before every meeting, so we come prepared.",
    "Answers quickly when something comes up before an event.",
    "Gives the team credit in front of members.",
    "",
  ],
  start: ["Share the semester calendar earlier, ideally before the first week.", "", "Check in one-on-one with new officers in their first month.", ""],
  change: [
    "Plans sometimes change after we've announced them — the vespers date moved twice.",
    "Meetings run long when settled decisions get reopened.",
    "",
    "",
  ],
};
await openRound();
let n = 0;
for (const role of ["events", "development", "treasurer", "marketing", "secretary", "vp_events_development", "vp_treasurer_marketing"]) {
  for (const a of (await people[role].db.rpc("my_feedback_assignments")).data ?? []) {
    const i = n++ % 4;
    const { error } = await people[role].db.rpc("submit_leader_feedback", {
      p_assignment_id: a.assignment_id,
      p_ratings: a.questions.map((_, j) => (j === 3 && i === 3 ? 0 : 3 + ((i + j) % 3))),
      p_keep_doing: SAMPLE.keep[i],
      p_start_doing: SAMPLE.start[i],
      p_change_or_stop: SAMPLE.change[i],
    });
    if (error) throw error;
  }
}
// The last submission closed it. Now an open round to try the forms in.
await openRound();

const lines = [
  "# Leadership feedback preview — TEST database only. Sample accounts, not real people.",
  `# Created ${new Date().toISOString()}. Re-run supabase/tests/preview-seed.mjs to reset.`,
  "",
  ...Object.values(people).map((p) => `${p.first.padEnd(7)} ${p.label.padEnd(24)} ${p.email.padEnd(48)} ${p.pw}`),
  "",
];
writeFileSync(".env.preview-logins.local", lines.join("\n"));
console.log("Preview data ready. Sign-ins written to .env.preview-logins.local");
