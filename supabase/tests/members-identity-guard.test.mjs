// Tests 20261227000000_members_identity_guard.sql through the real API. Run
// ONLY against the separate test Supabase project:
//
//   node --env-file=.env.test.local supabase/tests/members-identity-guard.test.mjs
//
// Needs TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY, TEST_SUPABASE_SERVICE_ROLE_KEY.
// Creates throwaway @southern.edu users that are confirmed directly, so no
// email is ever sent.

import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const env = (k) => {
  if (!process.env[k]) throw new Error(`Missing ${k}`);
  return process.env[k];
};
const URL_ = env("TEST_SUPABASE_URL");
const ANON = env("TEST_SUPABASE_ANON_KEY");
const service = createClient(URL_, env("TEST_SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});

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

const run = Date.now().toString(36);
const PASSWORD = `Pw-${randomUUID()}`;
const emailFor = (k) => `guardtest-${run}-${k}@southern.edu`;

async function makeUser(key) {
  const { data, error } = await service.auth.admin.createUser({ email: emailFor(key), password: PASSWORD, email_confirm: true });
  if (error) throw error;
  const db = createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: e2 } = await db.auth.signInWithPassword({ email: emailFor(key), password: PASSWORD });
  if (e2) throw e2;
  return { userId: data.user.id, email: emailFor(key), db };
}
async function makeMember(user, key, officerRole = null) {
  const { data, error } = await service
    .from("members")
    .insert({
      user_id: user?.userId ?? null,
      first_name: key,
      last_name: `Guard${run}`,
      email: user?.email ?? emailFor(key),
      member_since: "2026",
      officer_role: officerRole,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

console.log("\nSetup");
const officer = await makeUser("officer");
const officerRow = await makeMember(officer, "officer", "Social head");
const victim = await makeUser("victim"); // a signed-in officer the attacker wants to become
const victimRow = await makeMember(victim, "victim", "President");
const plain = await makeUser("plain"); // an ordinary member
const plainRow = await makeMember(plain, "plain");
const unclaimedOfficerRow = await makeMember(null, "unclaimedofficer", "Secretary");
const unclaimedRow = await makeMember(null, "unclaimed");
console.log("  created test users and member records");

const asOfficer = officer.db;
const upd = (patch, id) => asOfficer.from("members").update(patch).eq("id", id).select();
const blocked = (r) => Boolean(r.error) || (r.data ?? []).length === 0;
const row = async (id) => (await service.from("members").select("*").eq("id", id).single()).data;

console.log("\nAn officer can't take over a login");
check("Can't unlink another member's login", blocked(await upd({ user_id: null }, victimRow.id)));
check("Can't point another member's record at their own login", blocked(await upd({ user_id: officer.userId }, victimRow.id)));
check("Can't unlink their own login", blocked(await upd({ user_id: null }, officerRow.id)));
check("Can't point their own record at another login", blocked(await upd({ user_id: victim.userId }, officerRow.id)));
check("Can't link a login onto an unclaimed record", blocked(await upd({ user_id: officer.userId }, unclaimedOfficerRow.id)));
check("Can't change a record's id", blocked(await upd({ id: randomUUID() }, victimRow.id)));
check("Can't change a claimed member's email", blocked(await upd({ email: emailFor("x1") }, victimRow.id)));
check("Can't change an unclaimed officer's email", blocked(await upd({ email: emailFor("x2") }, unclaimedOfficerRow.id)));
check(
  "Can't insert a record linking someone's login to a different email",
  blocked(
    await asOfficer
      .from("members")
      .insert({ user_id: victim.userId, first_name: "x", last_name: "x", email: emailFor("x3"), member_since: "2026" })
      .select(),
  ),
);
const victimAfter = await row(victimRow.id);
check(
  "The other member's record is unchanged",
  victimAfter.user_id === victim.userId && victimAfter.email === victimRow.email && victimAfter.id === victimRow.id,
);
check("The officer is still only themself", (await asOfficer.rpc("current_member_id")).data === officerRow.id);
check("The other member is still themself", (await victim.db.rpc("current_member_id")).data === victimRow.id);

console.log("\nEverything else still works");
const asPresident = victim.db; // the President can change positions; other officers can't
const setRole = (db, role, id) => db.from("members").update({ officer_role: role }).eq("id", id).select();
check("A non-leader officer can't change positions", blocked(await setRole(asOfficer, "Finance head", plainRow.id)));
check("The President can give someone a position (/admin Roster)", !blocked(await setRole(asPresident, "Finance head", plainRow.id)));
check("…and clear it again", !blocked(await setRole(asPresident, null, plainRow.id)));
check("Officer can edit other fields (major, standing)", !blocked(await upd({ major: "Accounting", standing: "Junior" }, plainRow.id)));
check("Officer can fix the email on an unclaimed non-officer record", !blocked(await upd({ email: emailFor("fixed") }, unclaimedRow.id)));
check(
  "Officer can add an unclaimed roster record",
  !blocked(
    await asOfficer
      .from("members")
      .insert({ first_name: "new", last_name: `Guard${run}`, email: emailFor("newroster"), member_since: "2026" })
      .select(),
  ),
);
const { error: profileErr } = await plain.db.rpc("update_my_profile", {
  new_phone: "4235550100",
  new_sms_opt_in: false,
  new_directory_opt_in: true,
  new_notes: "guard test",
});
check("Member can still update their own profile", !profileErr, profileErr?.message);

// Claim flow: an officer adds someone to the roster, they sign up and claim it.
const claimant = await makeUser("claimant");
await makeMember(null, "claimant"); // unclaimed row with the claimant's email
const { data: claimed, error: claimErr } = await claimant.db.rpc("claim_roster", { lookup_email: claimant.email });
check("A new member can claim their own roster record", !claimErr && claimed?.user_id === claimant.userId, claimErr?.message);

// Join flow: someone signs up, an officer approves the request.
const joiner = await makeUser("joiner");
const { data: req, error: reqErr } = await service
  .from("join_requests")
  .insert({ user_id: joiner.userId, first_name: "joiner", last_name: `Guard${run}`, email: joiner.email })
  .select("id")
  .single();
if (reqErr) throw reqErr;
const { data: approved, error: approveErr } = await asOfficer.rpc("approve_join_request", { request_id: req.id });
check("Officer can approve a join request", !approveErr && approved?.user_id === joiner.userId, approveErr?.message);

// The same flow can't be bent: an officer edits a pending request to their own login.
const joiner2 = await makeUser("joiner2");
const { data: req2 } = await service
  .from("join_requests")
  .insert({ user_id: joiner2.userId, first_name: "joiner2", last_name: `Guard${run}`, email: emailFor("someoneelse") })
  .select("id")
  .single();
const { error: badApprove } = await asOfficer.rpc("approve_join_request", { request_id: req2.id });
check("Approving a request whose login and email don't match is refused", Boolean(badApprove));

// Leave no extra position holders behind for the other suites.
await service
  .from("members")
  .update({ officer_role: null })
  .in("id", [officerRow.id, victimRow.id, unclaimedOfficerRow.id]);

console.log("\nSummary");
console.log(`  ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
