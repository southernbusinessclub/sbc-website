// Security tests for leadership feedback. Run ONLY against a separate test
// Supabase project that already has every migration applied:
//
//   node --env-file=.env.test.local supabase/tests/leadership-feedback.test.mjs
//
// .env.test.local (gitignored) needs TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY,
// TEST_SUPABASE_SERVICE_ROLE_KEY and TEST_DATABASE_URL. Optionally
// TEST_SITE_URL + TEST_CRON_SECRET to also test /api/feedback/cron against a
// local `next dev` pointed at the test project.
//
// Creates throwaway @southern.edu auth users that are confirmed directly, so
// no email is ever sent.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const env = (k) => {
  if (!process.env[k]) throw new Error(`Missing ${k}`);
  return process.env[k];
};
const URL_ = env("TEST_SUPABASE_URL");
const ANON = env("TEST_SUPABASE_ANON_KEY");
const SERVICE = env("TEST_SUPABASE_SERVICE_ROLE_KEY");
// Supabase shows the connection string with the raw password; psql needs it
// percent-encoded.
const DB = env("TEST_DATABASE_URL").replace(/^(postgres(?:ql)?:\/\/[^:]+:)(.*)(@[^@]+)$/, (_, head, pw, tail) => {
  let raw = pw;
  try {
    if (/%[0-9A-Fa-f]{2}/.test(pw)) raw = decodeURIComponent(pw);
  } catch {}
  return head + encodeURIComponent(raw) + tail;
});

if (process.env.NEXT_PUBLIC_SUPABASE_URL && URL_ === process.env.NEXT_PUBLIC_SUPABASE_URL) {
  throw new Error("TEST_SUPABASE_URL matches the live project URL. Refusing to run.");
}

const service = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
// Errors carry only psql's stderr — never the command line, which holds the password.
const sql = (q) => {
  try {
    return execFileSync("psql", [DB, "-v", "ON_ERROR_STOP=1", "-qtAc", q], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (e) {
    throw new Error(`psql failed: ${String(e.stderr || "").trim()}`);
  }
};
const sqlFails = (q) => {
  try {
    sql(q);
    return null;
  } catch (e) {
    return e.message;
  }
};

let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
const section = (t) => console.log(`\n${t}`);
// An API write that was refused outright or matched no rows.
const denied = (r) => Boolean(r.error) || (r.data ?? []).length === 0;

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
const run = Date.now().toString(36);
const PEOPLE = {
  brooke: { role: "events" },
  steve: { role: "development" },
  sarah: { role: "treasurer" },
  nathan: { role: "marketing" },
  bella: { role: "secretary" },
  cody: { role: "vp_events_development" },
  andrew: { role: "vp_treasurer_marketing" },
  jv: { role: "president" },
  member: { role: null }, // an ordinary club member
};
const PASSWORD = `Pw-${randomUUID()}`;

section("Setup");
// Close anything a crashed earlier run left open, so rounds don't overlap.
sql("update public.feedback_rounds set closes_at = now() where opens_at <= now() and closes_at > now();");
sql("delete from public.feedback_rounds where kind = 'extra' and opens_at > now();");
// Roles come from members.position_key: only this run's people hold one, and
// the roles themselves start as the migration seeds them.
sql(`update public.members set position_key = null where position_key is not null;
     insert into public.officer_positions (key, title, reports_to, leads, sort) values
       ('president', 'President', null, true, 1),
       ('vp_events_development', 'Vice President', null, true, 2),
       ('vp_treasurer_marketing', 'Vice President', null, true, 3),
       ('secretary', 'Secretary', null, false, 4),
       ('events', 'Events Coordinator', 'vp_events_development', false, 5),
       ('development', 'Development Coordinator', 'vp_events_development', false, 6),
       ('treasurer', 'Treasurer', 'vp_treasurer_marketing', false, 7),
       ('marketing', 'Marketing Director', 'vp_treasurer_marketing', false, 8)
     on conflict (key) do update set title = excluded.title, reports_to = excluded.reports_to,
       leads = excluded.leads, sort = excluded.sort;
     delete from public.officer_positions where key not in ('president', 'vp_events_development',
       'vp_treasurer_marketing', 'secretary', 'events', 'development', 'treasurer', 'marketing');`);

for (const [key, p] of Object.entries(PEOPLE)) {
  p.email = `fbtest-${run}-${key}@southern.edu`;
  const { data, error } = await service.auth.admin.createUser({ email: p.email, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  p.userId = data.user.id;
  const { data: m, error: mErr } = await service
    .from("members")
    .insert({
      user_id: p.userId,
      first_name: key[0].toUpperCase() + key.slice(1),
      last_name: `Test${run}`,
      email: p.email,
      member_since: "2026",
      position_key: p.role,
    })
    .select("id")
    .single();
  if (mErr) throw mErr;
  p.memberId = m.id;
  p.db = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: signInErr } = await p.db.auth.signInWithPassword({ email: p.email, password: PASSWORD });
  if (signInErr) throw signInErr;
}
const anon = createClient(URL_, ANON, { auth: { persistSession: false } });
const { brooke, steve, sarah, nathan, bella, cody, andrew, jv, member } = PEOPLE;
console.log(`  created ${Object.keys(PEOPLE).length} test accounts (run ${run})`);

// The starting questions and review pairs, as the migration seeds them.
const SHARED = [
  "Communicates clearly and early enough to act on",
  "Follows through on what they commit to",
  "Gives officers the support they need to do their roles",
  "Listens to ideas and disagreement",
  "Comes prepared and uses meeting time well",
  "Gives officers real ownership without leaving them on their own",
];
const DEFAULT_QUESTIONS = [
  ...SHARED.map((text) => ({ leader_position: null, text })),
  { leader_position: "president", text: "Sets a clear direction and priorities for the club" },
  { leader_position: "president", text: "Makes timely decisions and keeps both VP areas connected" },
  { leader_position: "vp_events_development", text: "Plans events and development trips with enough lead time" },
  { leader_position: "vp_events_development", text: "Keeps Internal Affairs roles and tasks clear" },
  { leader_position: "vp_treasurer_marketing", text: "Reviews work and gives useful feedback quickly" },
  { leader_position: "vp_treasurer_marketing", text: "Keeps fundraising and marketing goals clear" },
];
const DEFAULT_PAIRS = [
  ["events", "vp_events_development"], ["events", "president"],
  ["development", "vp_events_development"], ["development", "president"],
  ["treasurer", "vp_treasurer_marketing"], ["treasurer", "president"],
  ["marketing", "vp_treasurer_marketing"], ["marketing", "president"],
  ["secretary", "vp_events_development"], ["secretary", "vp_treasurer_marketing"], ["secretary", "president"],
  ["vp_events_development", "president"], ["vp_treasurer_marketing", "president"],
].map(([reviewer_position, leader_position]) => ({ reviewer_position, leader_position }));
async function resetConfig() {
  const current = (await PEOPLE.jv.db.rpc("feedback_config")).data;
  const byText = new Map(current.questions.map((q) => [`${q.leader_position}|${q.text}`, q.id]));
  const { error } = await PEOPLE.jv.db.rpc("save_feedback_config", {
    p_questions: DEFAULT_QUESTIONS.map((q) => ({ ...q, id: byText.get(`${q.leader_position}|${q.text}`) })),
    p_pairs: DEFAULT_PAIRS,
  });
  if (error) throw new Error(`resetConfig: ${error.message}`);
}
await resetConfig();

const roundA = sql(
  "insert into public.feedback_rounds (name, kind, opens_at, closes_at) " +
    "values ('Test round A', 'extra', now(), now() + interval '1 day') returning id;",
);

const mine = async (p) => (await p.db.rpc("my_feedback_assignments")).data ?? [];
const idFor = async (p, leader) =>
  (await mine(p)).find((a) => a.leader_name.startsWith(leader[0].toUpperCase() + leader.slice(1)))?.assignment_id;
const RATINGS = [5, 4, 3, 0, 5, 4, 3, 2];
const submit = (p, assignmentId, ratings = RATINGS) =>
  p.db.rpc("submit_leader_feedback", {
    p_assignment_id: assignmentId,
    p_ratings: ratings,
    p_keep_doing: `keep ${randomUUID().slice(0, 6)}`,
    p_start_doing: "",
    p_change_or_stop: "an example",
  });

// ---------------------------------------------------------------------------
section("Assignments: each reviewer sees only their own");
const names = async (p) => (await mine(p)).map((a) => a.leader_name.split(" ")[0]).sort().join(",");
check("Brooke reviews Cody and JV", (await names(brooke)) === "Cody,Jv");
check("Sarah reviews Andrew and JV", (await names(sarah)) === "Andrew,Jv");
check("Bella reviews Andrew, Cody and JV", (await names(bella)) === "Andrew,Cody,Jv");
check("Cody reviews JV", (await names(cody)) === "Jv");
check("JV reviews nobody", (await names(jv)) === "");
check("JV is told a round is open", ((await jv.db.rpc("feedback_current_round")).data ?? []).length === 1);
check("A non-officer sees no assignments", (await names(member)) === "");
check("A non-officer isn't told about the round", ((await member.db.rpc("feedback_current_round")).data ?? []).length === 0);
check("Signed-out callers can't list assignments", Boolean((await anon.rpc("my_feedback_assignments")).error));

// ---------------------------------------------------------------------------
section("Submitting");
const sarahAndrew = await idFor(sarah, "andrew");
check("Brooke can't submit on Sarah's assignment (unassigned leader)", Boolean((await submit(brooke, sarahAndrew)).error));
check("Brooke can't submit with a made-up assignment id", Boolean((await submit(brooke, randomUUID())).error));
const brookeJv = await idFor(brooke, "jv");
check("7 ratings are rejected", Boolean((await submit(brooke, brookeJv, RATINGS.slice(1))).error));
check("A rating of 6 is rejected", Boolean((await submit(brooke, brookeJv, [6, 4, 3, 0, 5, 4, 3, 2])).error));
check("A rating of -1 is rejected", Boolean((await submit(brooke, brookeJv, [-1, 4, 3, 0, 5, 4, 3, 2])).error));
check("Brooke submits for JV", !(await submit(brooke, brookeJv)).error);
check("Brooke can't submit for JV twice", Boolean((await submit(brooke, brookeJv)).error));
check("Brooke's JV form shows Submitted", (await mine(brooke)).find((a) => a.assignment_id === brookeJv)?.submitted === true);
check("A non-officer can't submit on Brooke's assignment", Boolean((await submit(member, await idFor(brooke, "cody"))).error));
check("Signed-out callers can't submit", Boolean((await submit({ db: anon }, await idFor(steve, "jv"))).error));

for (const [p, leader] of [
  [steve, "jv"],
  [sarah, "jv"],
  [nathan, "jv"],
  [brooke, "cody"],
  [steve, "cody"],
  [bella, "cody"],
  [sarah, "andrew"],
]) {
  const { error } = await submit(p, await idFor(p, leader));
  if (error) throw new Error(`setup submit failed: ${error.message}`);
}
check("JV has 4, Cody 3, Andrew 1 responses", sql(
  `select string_agg(n::text, ',' order by leader_member_id = '${jv.memberId}' desc, leader_member_id = '${cody.memberId}' desc)
   from (select leader_member_id, count(*) n from public.feedback_responses where round_id = '${roundA}' group by 1) x;`,
) === "4,3,1");

// ---------------------------------------------------------------------------
section("No direct reads or writes through the API");
for (const table of [
  "feedback_responses",
  "feedback_assignments",
  "feedback_rounds",
  "feedback_round_leaders",
  "feedback_questions",
  "feedback_review_pairs",
  "leadership_change_log",
  "feedback_windows",
  "feedback_email_log",
]) {
  const asReviewer = await brooke.db.from(table).select("*");
  const asLeader = await jv.db.from(table).select("*");
  const asAnon = await anon.from(table).select("*");
  check(
    `${table}: no select for reviewer, leader or anon`,
    [asReviewer, asLeader, asAnon].every((r) => r.error || (r.data ?? []).length === 0),
  );
}
check(
  "Reviewer can't insert a response directly",
  Boolean((await brooke.db.from("feedback_responses").insert({ round_id: roundA, leader_member_id: jv.memberId, ratings: RATINGS })).error),
);
check(
  "Reviewer can't flip an assignment to unsubmitted",
  ((await brooke.db.from("feedback_assignments").update({ submitted: false }).eq("id", brookeJv).select()).data ?? []).length === 0 &&
    sql(`select submitted from public.feedback_assignments where id = '${brookeJv}';`) === "t",
);
check(
  "Officer can't write questions directly",
  Boolean((await brooke.db.from("feedback_questions").insert({ text: "x", sort: 1 })).error),
);
check(
  "Officer can't write review pairs directly",
  Boolean((await brooke.db.from("feedback_review_pairs").insert({ reviewer_position: "events", leader_position: "vp_treasurer_marketing" })).error),
);
check(
  "Officer can't edit roles directly, even as a leader",
  denied(await brooke.db.from("officer_positions").update({ leads: true }).eq("key", "events").select()) &&
    denied(await jv.db.from("officer_positions").update({ title: "x" }).eq("key", "events").select()) &&
    sql("select title || leads from public.officer_positions where key = 'events';") === "Events Coordinatorfalse",
);
check(
  "Officer can't read the change log",
  Boolean((await brooke.db.from("leadership_change_log").select("*")).error),
);
for (const fn of ["feedback_emails_due", "feedback_tick", "feedback_open_due_rounds", "feedback_scramble_closed_rounds"]) {
  check(`Officer can't call ${fn}`, Boolean((await brooke.db.rpc(fn)).error));
}
check("Officer can't call feedback_scramble_round", Boolean((await brooke.db.rpc("feedback_scramble_round", { p_round_id: roundA })).error));
check("Officer can't call feedback_mark_email_sent", Boolean((await brooke.db.rpc("feedback_mark_email_sent", { p_batch_key: "x" })).error));

// ---------------------------------------------------------------------------
section("Results stay hidden while the round is open");
for (const p of [jv, cody, andrew]) {
  const { data, error } = await p.db.rpc("my_feedback_results");
  check(`${p.email.split("-")[2].split("@")[0]}: no results while open`, !error && (data ?? []).length === 0);
}
const progress = (await cody.db.rpc("feedback_round_progress")).data ?? [];
check("Cody sees round-wide progress 8 of 13", progress[0]?.submitted === 8 && progress[0]?.assigned === 13);
check("Brooke (not a manager) sees no progress", ((await brooke.db.rpc("feedback_round_progress")).data ?? []).length === 0);
check(
  "Progress has only counts, no names",
  JSON.stringify(Object.keys(progress[0] ?? {}).sort()) === JSON.stringify(["assigned", "closes_at", "kind", "round_name", "submitted"]),
);

// ---------------------------------------------------------------------------
section("Rounds: one at a time, no early close, no extension");
check("Brooke can't open an extra round", Boolean((await brooke.db.rpc("open_extra_feedback_round")).error));
check("Cody can't open a second round while one is open", Boolean((await cody.db.rpc("open_extra_feedback_round")).error));
check(
  "An open round can't be extended",
  Boolean(sqlFails(`update public.feedback_rounds set closes_at = closes_at + interval '1 day' where id = '${roundA}';`)),
);
check(
  "An open round can't be moved",
  Boolean(sqlFails(`update public.feedback_rounds set opens_at = opens_at - interval '1 day' where id = '${roundA}';`)),
);
check("An opened round can't be deleted", Boolean(sqlFails(`delete from public.feedback_rounds where id = '${roundA}';`)));
check(
  "Responses can't be edited even by the database owner",
  Boolean(sqlFails(`update public.feedback_responses set keep_doing = 'x' where round_id = '${roundA}';`)),
);
check(
  "Responses can't be deleted even by the database owner",
  Boolean(sqlFails(`delete from public.feedback_responses where round_id = '${roundA}';`)),
);

// ---------------------------------------------------------------------------
section("xmin no longer links a response to its reviewer");
const xmins = sql(
  `select count(distinct xmin::text) from (select xmin from public.feedback_responses where round_id = '${roundA}'
   union all select xmin from public.feedback_assignments where round_id = '${roundA}') x;`,
);
check("All of the round's responses and assignments share one xmin after each submit", xmins === "1", `distinct xmin = ${xmins}`);

// ---------------------------------------------------------------------------
section("Impersonation through the members table (Brooke is an officer)");
const before = sql(`select user_id || '|' || email || '|' || id from public.members where id = '${jv.memberId}';`);
const upd = (patch, id) => brooke.db.from("members").update(patch).eq("id", id).select();
check("Can't unlink her own login", denied(await upd({ user_id: null }, brooke.memberId)));
check("Can't unlink JV's login", denied(await upd({ user_id: null }, jv.memberId)));
check("Can't move her login onto JV's record", denied(await upd({ user_id: brooke.userId }, jv.memberId)));
check("Can't move JV's login onto her record", denied(await upd({ user_id: jv.userId }, brooke.memberId)));
check("Can't change JV's email", denied(await upd({ email: `fbtest-${run}-x@southern.edu` }, jv.memberId)));
check("Can't change JV's record id", denied(await upd({ id: randomUUID() }, jv.memberId)));
check("Can't delete JV's record", denied(await brooke.db.from("members").delete().eq("id", jv.memberId).select()));
check("Can't claim JV's record by email", !(await brooke.db.rpc("claim_roster", { lookup_email: jv.email })).data?.id);
check("JV's record is unchanged", sql(`select user_id || '|' || email || '|' || id from public.members where id = '${jv.memberId}';`) === before);
check("Brooke still only sees her own assignments", (await names(brooke)) === "Cody,Jv");
const fieldEdit = await upd({ major: "Accounting" }, member.memberId);
check("Officers can still edit other roster fields (/admin keeps working)", !fieldEdit.error && fieldEdit.data?.length === 1);

// ---------------------------------------------------------------------------
section("Who holds a role: only the President and Vice Presidents change it");
const setRole = (p, key, id) => p.db.from("members").update({ position_key: key }).eq("id", id).select();
const roleOf = (id) => sql(`select coalesce(officer_role, '-') from public.members where id = '${id}';`);
const cfg = async (p) => (await p.db.rpc("feedback_config")).data;
check("Brooke (Events Coordinator) can't give someone a role", denied(await setRole(brooke, "secretary", member.memberId)));
check("Brooke can't make herself President", denied(await setRole(brooke, "president", brooke.memberId)));
check("Brooke can't remove someone's role", denied(await setRole(brooke, null, steve.memberId)));
check("A non-officer can't give themself a role", denied(await setRole(member, "president", member.memberId)));
check(
  "Those roles are unchanged",
  roleOf(member.memberId) === "-" && roleOf(brooke.memberId) === "Events Coordinator" &&
    roleOf(steve.memberId) === "Development Coordinator",
);
check("A role has to exist", Boolean((await setRole(cody, "supreme_leader", member.memberId)).error));
check(
  "Typing a title doesn't pick a role (two roles are both Vice President)",
  Boolean((await cody.db.from("members").update({ officer_role: "Vice President" }).eq("id", member.memberId).select()).error),
);
check("Cody (Vice President) can give someone a role", !denied(await setRole(cody, "secretary", member.memberId)));
check("Their title comes from the role", roleOf(member.memberId) === "Secretary");
check("Cody can remove it again", !denied(await setRole(cody, null, member.memberId)));
const positionLog = (await cfg(jv)).log;
check(
  "Both changes are logged with Cody's name",
  positionLog[0]?.by.startsWith("Cody") && positionLog[0]?.what.startsWith("Removed Member") &&
    positionLog[1]?.by.startsWith("Cody") && positionLog[1]?.what.startsWith("Made Member"),
  JSON.stringify(positionLog.slice(0, 2)),
);

// ---------------------------------------------------------------------------
section("Form previews (President and VPs)");
const responsesBefore = sql(`select count(*) from public.feedback_responses where round_id = '${roundA}';`);
const previews = (await jv.db.rpc("feedback_form_previews")).data ?? [];
check("JV sees a view-only form for each of the 3 leaders", previews.length === 3 && previews.every((p) => p.questions.length === 8));
check(
  "The President's preview matches what reviewers see in the open round",
  JSON.stringify(previews.find((p) => p.leader_label === "President")?.questions) ===
    JSON.stringify((await mine(steve)).find((a) => a.leader_label === "President")?.questions) &&
    previews.every((p) => p.source === "open"),
);
check(
  "Cody and Andrew see them too",
  ((await cody.db.rpc("feedback_form_previews")).data ?? []).length === 3 &&
    ((await andrew.db.rpc("feedback_form_previews")).data ?? []).length === 3,
);
check("Brooke sees none", ((await brooke.db.rpc("feedback_form_previews")).data ?? []).length === 0);
check("Previewing saved nothing", sql(`select count(*) from public.feedback_responses where round_id = '${roundA}';`) === responsesBefore);

// ---------------------------------------------------------------------------
section("Question editor");
const saveAs = (p, questions, pairs = DEFAULT_PAIRS) =>
  p.db.rpc("save_feedback_config", { p_questions: questions, p_pairs: pairs });
const withIds = async () => (await cfg(jv)).questions;
check("Brooke can't open the editor", (await cfg(brooke)) === null);
check("Brooke can't save questions", Boolean((await saveAs(brooke, await withIds())).error));
check(
  "Nobody can review themselves",
  Boolean((await saveAs(cody, await withIds(), [...DEFAULT_PAIRS, { reviewer_position: "president", leader_position: "president" }])).error),
);
check(
  "Only the President and VPs can be reviewed",
  Boolean((await saveAs(cody, await withIds(), [...DEFAULT_PAIRS, { reviewer_position: "president", leader_position: "events" }])).error),
);
check("Empty questions are refused", Boolean((await saveAs(cody, [...(await withIds()), { leader_position: null, text: "   " }])).error));
check("A reviewed leader needs at least one question", Boolean((await saveAs(cody, [])).error));
const NEW_Q = "Runs officer meetings that end on time";
const added = await saveAs(cody, [...(await withIds()), { leader_position: "president", text: NEW_Q }]);
check("Cody adds a question about the President", !added.error && added.data?.changed === true, added.error?.message);
check("It doesn't change the open round, which already has responses", added.data?.applied_to_open_round === false);
check("Reviewers in the open round still see 8 questions", (await mine(nathan)).every((a) => a.questions.length === 8));
const editLog = (await cfg(andrew)).log;
check(
  "Andrew sees who added it, and that it waits for the next round",
  editLog.some((l) => l.by.startsWith("Cody") && l.what.includes(NEW_Q)) &&
    editLog.some((l) => l.what.startsWith("Applies from the next round")),
);
check("JV sees the same log", JSON.stringify((await cfg(jv)).log[0]) === JSON.stringify(editLog[0]));
const noop = await saveAs(cody, await withIds());
check("Saving with no changes logs nothing", noop.data?.changed === false && JSON.stringify((await cfg(jv)).log[0]) === JSON.stringify(editLog[0]));

// ---------------------------------------------------------------------------
section("Roles: leaders rename, add and remove them; everything follows the role");
const saveRole = (p, key, title, reportsTo = null, leads = false) =>
  p.db.rpc("save_officer_role", { p_key: key, p_title: title, p_reports_to: reportsTo, p_leads: leads });
const roleName = async (key) => (await cfg(jv)).positions.find((r) => r.key === key)?.name;
check(
  "The two Vice Presidents are told apart by who reports to them",
  (await roleName("vp_events_development")) === "Vice President (oversees Events Coordinator and Development Coordinator)" &&
    (await roleName("vp_treasurer_marketing")) === "Vice President (oversees Treasurer and Marketing Director)",
);
check("Brooke can't rename a role", Boolean((await saveRole(brooke, "events", "Events Lead", "vp_events_development")).error));
check("Brooke can't add a role", Boolean((await saveRole(brooke, null, "Historian")).error));
check("Brooke can't remove a role", Boolean((await brooke.db.rpc("delete_officer_role", { p_key: "marketing" })).error));
const renamed = await saveRole(cody, "events", "Events Director", "vp_events_development");
check("Cody renames Events Coordinator to Events Director", !renamed.error, renamed.error?.message);
check("Brooke's title follows the role", roleOf(brooke.memberId) === "Events Director");
check("…and she still reviews the same leaders", (await names(brooke)) === "Cody,Jv");
check(
  "Cody's full name follows the rename",
  (await roleName("vp_events_development")) === "Vice President (oversees Events Director and Development Coordinator)",
);
check("Cody renames the President role", !(await saveRole(cody, "president", "Club President", null, true)).error);
check(
  "The open round's forms show the new title right away",
  (await mine(steve)).find((a) => a.leader_name.startsWith("Jv"))?.leader_label === "Club President",
);
check("JV keeps leader access through the rename", (await cfg(jv)) !== null);
check(
  "The preview shows it too",
  ((await jv.db.rpc("feedback_form_previews")).data ?? []).some((p) => p.leader_label === "Club President"),
);
const newRole = await saveRole(andrew, null, "Fundraising Chair", "vp_treasurer_marketing");
check("Andrew adds a Fundraising Chair reporting to him", !newRole.error && Boolean(newRole.data), newRole.error?.message);
check(
  "His full name now includes it",
  (await roleName("vp_treasurer_marketing")) === "Vice President (oversees Treasurer, Marketing Director and Fundraising Chair)",
);
check("Andrew gives the new role to someone", !denied(await setRole(andrew, newRole.data, member.memberId)));
check("A role someone holds can't be removed", Boolean((await andrew.db.rpc("delete_officer_role", { p_key: newRole.data })).error));
await setRole(andrew, null, member.memberId);
check("Once nobody holds it, it can", !(await andrew.db.rpc("delete_officer_role", { p_key: newRole.data })).error);
check(
  "A role can't report to itself through another",
  Boolean((await saveRole(cody, "vp_events_development", "Vice President", "events", true)).error),
);
sql(`update public.members set position_key = null where id in ('${jv.memberId}', '${andrew.memberId}');`);
check("The last leader can't give up their leader role", denied(await setRole(cody, null, cody.memberId)) && roleOf(cody.memberId) === "Vice President");
check(
  "…or remove leader access from it",
  Boolean((await saveRole(cody, "vp_events_development", "Vice President", null, false)).error),
);
sql(`update public.members set position_key = 'president' where id = '${jv.memberId}';
     update public.members set position_key = 'vp_treasurer_marketing' where id = '${andrew.memberId}';`);
const roleLog = (await cfg(andrew)).log.map((l) => `${l.by.split(" ")[0]}: ${l.what}`);
check(
  "The log shows who changed which role",
  roleLog.includes("Cody: Renamed Events Coordinator to Events Director") &&
    roleLog.includes("Andrew: Added the role Fundraising Chair") &&
    roleLog.includes("Andrew: Removed the role Fundraising Chair"),
  JSON.stringify(roleLog.slice(0, 10)),
);
await saveRole(cody, "events", "Events Coordinator", "vp_events_development");
await saveRole(cody, "president", "President", null, true);
check("Titles restored", roleOf(brooke.memberId) === "Events Coordinator" && roleOf(jv.memberId) === "President");

// ---------------------------------------------------------------------------
section("Cron route");
if (process.env.TEST_SITE_URL && process.env.TEST_CRON_SECRET) {
  const post = (auth) =>
    fetch(`${process.env.TEST_SITE_URL}/api/feedback/cron`, { method: "POST", headers: auth ? { Authorization: auth } : {} });
  check("No secret → 401", (await post(null)).status === 401);
  check("Wrong secret → 401", (await post("Bearer nope")).status === 401);
  check("GET isn't allowed", (await fetch(`${process.env.TEST_SITE_URL}/api/feedback/cron`)).status === 405);
  const res = await post(`Bearer ${process.env.TEST_CRON_SECRET}`);
  const body = await res.json();
  const opened = body.batches?.find((b) => b.batch === `round:${roundA}:opened`);
  check("Right secret → dry run lists the opened batch, sends nothing", res.ok && body.mode === "dry-run" && opened?.recipients === 7 && opened?.sent === 0);
  check("Response contains no email addresses", !JSON.stringify(body).includes("@"));
} else {
  console.log("  (skipped — set TEST_SITE_URL and TEST_CRON_SECRET to run)");
}

// ---------------------------------------------------------------------------
section("After the round closes");
sql(`update public.feedback_rounds set closes_at = now() where id = '${roundA}';`);
check("Nathan can't submit after close", Boolean((await submit(nathan, await idFor(nathan, "andrew"))).error));
const jvResults = (await jv.db.rpc("my_feedback_results")).data ?? [];
check("JV sees results (4 responses)", jvResults.length === 1 && jvResults[0].response_count === 4);
check(
  "JV's averages leave out Not sure",
  jvResults[0]?.averages?.[0] == 5 && jvResults[0]?.averages?.[3] === null && jvResults[0]?.averages?.[7] == 2,
  JSON.stringify(jvResults[0]?.averages),
);
check("JV's empty written answers are dropped", jvResults[0]?.start_doing?.length === 0 && jvResults[0]?.keep_doing?.length === 4);
check("JV's results carry no reviewer info", !JSON.stringify(jvResults).match(/fbtest|member|reviewer/i));
check("Cody sees results (exactly 3)", ((await cody.db.rpc("my_feedback_results")).data ?? []).length === 1);
check("Andrew sees nothing (only 1 response)", ((await andrew.db.rpc("my_feedback_results")).data ?? []).length === 0);
check("Brooke (not reviewed) sees nothing", ((await brooke.db.rpc("my_feedback_results")).data ?? []).length === 0);
check("Round was scrambled on close", sql(`select scrambled_at is not null from public.feedback_rounds where id = '${roundA}';`) === "t");
check(
  "A closed round can't be reopened",
  Boolean(sqlFails(`update public.feedback_rounds set closes_at = now() + interval '1 day' where id = '${roundA}';`)),
);
check("A closed round can't be renamed", Boolean(sqlFails(`update public.feedback_rounds set name = 'x' where id = '${roundA}';`)));

// ---------------------------------------------------------------------------
section("Results stay with the person, not the position");
check("Cody moves JV to Secretary", !denied(await setRole(cody, "secretary", jv.memberId)));
check("Cody makes Brooke President", !denied(await setRole(cody, "president", brooke.memberId)));
const jvMoved = (await jv.db.rpc("my_feedback_results")).data ?? [];
check("JV still sees the results about him, labeled President", jvMoved.length === 1 && jvMoved[0].leader_label === "President");
check("The new President sees none of them", ((await brooke.db.rpc("my_feedback_results")).data ?? []).length === 0);
check("JV, no longer a leader, loses the editor", (await cfg(jv)) === null);
check("Brooke, now President, gets it", (await cfg(brooke)) !== null);
await setRole(cody, "president", jv.memberId);
await setRole(cody, "events", brooke.memberId);
check("Roles restored", roleOf(jv.memberId) === "President" && roleOf(brooke.memberId) === "Events Coordinator");
check("Cody renames the President role after the round closed", !(await saveRole(cody, "president", "Club President", null, true)).error);
check(
  "Closed results keep the title JV had then",
  ((await jv.db.rpc("my_feedback_results")).data ?? [])[0]?.leader_label === "President",
);
await saveRole(cody, "president", "President", null, true);

// ---------------------------------------------------------------------------
section("Extra rounds and the schedule");
const soon = sql(
  "insert into public.feedback_rounds (name, kind, opens_at, closes_at) " +
    "values ('Test scheduled soon', 'scheduled', now() + interval '10 days', now() + interval '11 days') returning id;",
);
check("Extra round refused when a scheduled round starts within 14 days", Boolean((await cody.db.rpc("open_extra_feedback_round")).error));
sql(`delete from public.feedback_rounds where id = '${soon}';`);

// ---------------------------------------------------------------------------
section("Dates: this school year and next");
const cy = Number(sql("select public.feedback_current_school_year();"));
const ny = cy + 1;
const day = (offset) => sql(`select ((now() at time zone 'America/New_York')::date + ${offset})::text;`);
const win = (term, o, b, c) => ({ term, opens_on: o, break_starts_on: b, closes_on: c });
const schedule = async (p) => (await p.db.rpc("feedback_schedule")).data ?? [];
const rowOf = (rows, year, term) => rows.find((r) => r.school_year_start === year && r.term === term);
const springRound = () => sql(`select id from public.feedback_rounds where school_year_start = ${cy} and term = 'spring';`);
const springBefore = springRound();

let rows = await schedule(jv);
check(
  "Leaders see all three windows of this year and next",
  rows.length === 6 && rows[0].school_year_start === cy && rows[5].school_year_start === ny,
  JSON.stringify(rows.map((r) => `${r.school_year_start}-${r.term}`)),
);
check("Brooke sees no schedule", (await schedule(brooke)).length === 0);
const spring = rowOf(rows, cy, "spring");
check(
  "This year's Spring keeps its saved dates and stays scheduled",
  spring?.opens_on === "2027-02-26" && spring?.break_starts_on === "2027-03-12" && spring?.closes_on === "2027-03-21" &&
    spring?.round_status === "scheduled" && spring?.confirmed === true,
  JSON.stringify(spring),
);
check(
  "Brooke can't save dates",
  Boolean((await brooke.db.rpc("save_feedback_schedule", { p_school_year_start: cy, p_windows: [] })).error),
);

// A past window (its break has ended) can be recorded but never opens.
const pastFall = win("fall", day(-60), day(-45), day(-40));
const savedPast = await andrew.db.rpc("save_feedback_schedule", { p_school_year_start: cy, p_windows: [pastFall] });
check("Andrew records a past Fall window", !savedPast.error, savedPast.error?.message);
rows = await schedule(jv);
check("It shows as past", rowOf(rows, cy, "fall")?.state === "past" && !rowOf(rows, cy, "fall")?.round_status);
check(
  "Recording it didn't touch Spring or the year's confirmation",
  springRound() === springBefore && rowOf(rows, cy, "spring")?.confirmed === true,
);
check("Confirming the year still works with a past window", !(await jv.db.rpc("confirm_feedback_schedule", { p_school_year_start: cy })).error);
sql("select public.feedback_tick();");
check(
  "The past window never gets a round",
  sql(`select count(*) from public.feedback_rounds where school_year_start = ${cy} and term = 'fall';`) === "0",
);

// A window that includes today would open at once: refused.
const nowWindow = win("christmas", day(-20), day(-3), day(5));
const refused = await andrew.db.rpc("save_feedback_schedule", { p_school_year_start: cy, p_windows: [nowWindow] });
check("A window that includes today is refused", Boolean(refused.error) && /right away/.test(refused.error.message), refused.error?.message);
check("…and nothing was saved", rowOf(await schedule(jv), cy, "christmas")?.state === "empty");
sql(`insert into public.feedback_windows values (${cy}, 'christmas', '${day(-20)}', '${day(-3)}', '${day(5)}');`);
check(
  "Confirming refuses a saved window that has since reached today",
  Boolean((await jv.db.rpc("confirm_feedback_schedule", { p_school_year_start: cy })).error),
);
sql(`delete from public.feedback_windows where school_year_start = ${cy} and term = 'christmas';`);

check(
  "Years other than this one and next are refused",
  Boolean((await andrew.db.rpc("save_feedback_schedule", { p_school_year_start: cy + 2, p_windows: [] })).error),
);
check(
  "Dates outside the school year are refused",
  Boolean(
    (await andrew.db.rpc("save_feedback_schedule", {
      p_school_year_start: ny,
      p_windows: [win("fall", `${ny + 1}-09-30`, `${ny + 1}-10-14`, `${ny + 1}-10-17`)],
    })).error,
  ),
);
check(
  "A window opening less than 14 days before its break is refused",
  Boolean(
    (await cody.db.rpc("save_feedback_schedule", {
      p_school_year_start: ny,
      p_windows: [win("fall", `${ny}-10-05`, `${ny}-10-14`, `${ny}-10-17`)],
    })).error,
  ),
);

// Next year: entered separately, confirmed separately.
const nextWindows = [
  win("fall", `${ny}-09-30`, `${ny}-10-14`, `${ny}-10-17`),
  win("christmas", `${ny}-11-29`, `${ny}-12-17`, `${ny + 1}-01-09`),
  win("spring", `${ny + 1}-02-24`, `${ny + 1}-03-10`, `${ny + 1}-03-19`),
];
check("Andrew saves next year", !(await andrew.db.rpc("save_feedback_schedule", { p_school_year_start: ny, p_windows: nextWindows })).error);
const nextRounds = () => sql(`select count(*) from public.feedback_rounds where school_year_start = ${ny};`);
check("Saved but unconfirmed creates no rounds", nextRounds() === "0");
check("JV confirms next year", !(await jv.db.rpc("confirm_feedback_schedule", { p_school_year_start: ny })).error);
check(
  "Confirming creates 3 rounds, midnight to 11:59 pm Eastern",
  sql(
    `select string_agg(to_char(opens_at at time zone 'America/New_York', 'MM-DD HH24:MI') || '>' ||
       to_char(closes_at at time zone 'America/New_York' - interval '1 minute', 'MM-DD HH24:MI'), ' ' order by opens_at)
     from public.feedback_rounds where school_year_start = ${ny};`,
  ) === "09-30 00:00>10-17 23:59 11-29 00:00>01-09 23:59 02-24 00:00>03-19 23:59",
);
check("This year is unaffected", springRound() === springBefore);
const movedFall = win("fall", `${ny}-09-29`, `${ny}-10-14`, `${ny}-10-17`);
await cody.db.rpc("save_feedback_schedule", { p_school_year_start: ny, p_windows: [movedFall] });
rows = await schedule(jv);
check(
  "Changing an upcoming window drops just its round and asks for confirming again",
  nextRounds() === "2" && rowOf(rows, ny, "fall")?.confirmed === false && rowOf(rows, ny, "spring")?.round_status === "scheduled",
);
check("Reconfirming schedules it again", !(await jv.db.rpc("confirm_feedback_schedule", { p_school_year_start: ny })).error && nextRounds() === "3");
await cody.db.rpc("save_feedback_schedule", { p_school_year_start: ny, p_windows: [win("christmas", "", "", "")] });
check(
  "Clearing a window removes it and its round",
  rowOf(await schedule(jv), ny, "christmas")?.state === "empty" && nextRounds() === "2",
);
const scheduleLog = (await cfg(jv)).log.map((l) => l.what);
check(
  "Date changes are logged",
  scheduleLog.some((w) => w.startsWith(`Saved ${cy}–`) && w.includes("past, inactive")) &&
    scheduleLog.some((w) => w.startsWith(`Confirmed the ${ny}–`)),
);
// Clean up: next year and the past Fall window go; this year's Spring stays.
sql(`delete from public.feedback_rounds where school_year_start = ${ny};
     delete from public.feedback_year_confirmations where school_year_start = ${ny};
     delete from public.feedback_windows where school_year_start = ${ny};
     delete from public.feedback_windows where school_year_start = ${cy} and term = 'fall';`);

// ---------------------------------------------------------------------------
section("Round closes early once every form is in");
const { data: roundB, error: openErr } = await cody.db.rpc("open_extra_feedback_round");
check("Cody opens an extra round", !openErr && Boolean(roundB), openErr?.message);
check(
  "It closes at 11:59 pm Eastern on its 14th day",
  sql(
    `select ((closes_at - interval '1 minute') at time zone 'America/New_York')::date - (opens_at at time zone 'America/New_York')::date
       || ' ' || to_char((closes_at - interval '1 minute') at time zone 'America/New_York', 'HH24:MI')
     from public.feedback_rounds where id = '${roundB}';`,
  ) === "13 23:59",
);

// Before round B's first response, an edit still updates it.
const bQuestions = async (p, label) => (await mine(p)).find((a) => a.leader_label === label)?.questions;
check("Round B opened with the added question (9 about the President)", (await bQuestions(steve, "President"))?.length === 9);
const REWORDED = "Communicates clearly, early enough to act on";
const edited = (await withIds()).map((q) => (q.text === SHARED[0] ? { ...q, text: REWORDED } : q));
const i1 = edited.findIndex((q) => q.text === SHARED[1]);
const i2 = edited.findIndex((q) => q.text === SHARED[2]);
[edited[i1], edited[i2]] = [edited[i2], edited[i1]];
const noMarketingForJv = DEFAULT_PAIRS.filter((p) => !(p.reviewer_position === "marketing" && p.leader_position === "president"));
const applied = await saveAs(andrew, edited, noMarketingForJv);
check("Andrew's edit applies to round B, which has no responses yet", applied.data?.applied_to_open_round === true, applied.error?.message);
check("Reviewers see the reworded question", (await bQuestions(steve, "President"))?.[0] === REWORDED);
check("…and the new order", (await bQuestions(steve, "President"))?.[1] === SHARED[2]);
check("Nathan (Marketing) no longer reviews JV in round B", !(await mine(nathan)).some((a) => a.leader_label === "President"));
const appliedLog = (await cfg(jv)).log.slice(0, 6).map((l) => l.what);
check(
  "The log lists each change",
  appliedLog.some((w) => w.startsWith("Reworded")) && appliedLog.some((w) => w.startsWith("Reordered")) &&
    appliedLog.includes("Marketing Director no longer reviews President") &&
    appliedLog.some((w) => w.startsWith("Applied to the open round")),
  JSON.stringify(appliedLog),
);
const ratingsFor = (a) => a.questions.map(() => 4);
const brookeB = (await mine(brooke)).find((a) => a.leader_name.startsWith("Cody"));
const first = await submit(brooke, brookeB.assignment_id, ratingsFor(brookeB));
check("First response in round B", !first.error, first.error?.message);
const late = await saveAs(andrew, await withIds(), DEFAULT_PAIRS);
check("After the first response, edits wait for the next round", late.data?.changed === true && late.data?.applied_to_open_round === false);
check("Round B's forms didn't change", !(await mine(nathan)).some((a) => a.leader_label === "President"));

for (const p of [brooke, steve, sarah, nathan, bella, cody, andrew]) {
  for (const a of await mine(p)) {
    if (a.submitted) continue;
    const { error } = await submit(p, a.assignment_id, ratingsFor(a));
    if (error) throw new Error(`round B submit failed: ${error.message}`);
  }
}
check("Round closed after the last form", ((await jv.db.rpc("feedback_current_round")).data ?? []).length === 0);
check("Andrew now sees round B results (3 responses)", ((await andrew.db.rpc("my_feedback_results")).data ?? []).length === 1);
const jvB = ((await jv.db.rpc("my_feedback_results")).data ?? [])[0];
check("JV's round B results use round B's questions", jvB?.questions.length === 9 && jvB?.questions[0] === REWORDED && jvB?.response_count === 6);
await resetConfig();

// ---------------------------------------------------------------------------
section("Only the intended functions are callable from the API");
const API = [
  "confirm_feedback_schedule", "delete_officer_role", "feedback_config", "feedback_current_round", "feedback_form_previews",
  "feedback_round_progress", "feedback_schedule", "is_leader", "my_feedback_assignments", "my_feedback_results",
  "open_extra_feedback_round", "save_feedback_config", "save_feedback_schedule", "save_officer_role", "submit_leader_feedback",
];
const privs = sql(
  `select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute') || ':' ||
     has_function_privilege('authenticated', p.oid, 'execute'), ',' order by p.proname)
   from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and (p.proname like '%feedback%' or p.proname like '%officer_%' or p.proname in ('is_leader', 'members_guard_position',
          'members_guard_identity', 'members_check_leader_remains'));`,
).split(",").map((x) => x.split(":"));
check("Signed-out visitors can call none of them", privs.every(([, a]) => a === "false"), JSON.stringify(privs.filter(([, a]) => a !== "false")));
const callable = privs.filter(([, , au]) => au === "true").map(([n]) => n).sort();
check("Signed-in users can call exactly the page's functions", JSON.stringify(callable) === JSON.stringify(API), JSON.stringify(callable));

// ---------------------------------------------------------------------------
section("Summary");
console.log(`  ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
