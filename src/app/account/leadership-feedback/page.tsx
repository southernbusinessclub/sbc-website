import { redirect } from "next/navigation";
import { Button, Card, Icon } from "@/components/ui";
import { FeedbackForms } from "@/components/account/feedback/FeedbackForms";
import { FeedbackResults } from "@/components/account/feedback/FeedbackResults";
import { FormPreviews } from "@/components/account/feedback/FormPreviews";
import { QuestionEditor } from "@/components/account/feedback/QuestionEditor";
import { RoundManager } from "@/components/account/feedback/RoundManager";
import { FEEDBACK_INTRO, FEEDBACK_PRIVACY } from "@/lib/leadership-feedback";
import { isSupabaseConfigured } from "@/lib/supabase/is-configured";
import { createClient } from "@/lib/supabase/server";
import styles from "@/components/account/feedback/feedback.module.css";

export const metadata = { title: "Leadership feedback · Southern Business Club" };

export default async function LeadershipFeedbackPage() {
  if (!isSupabaseConfigured()) {
    redirect("/login");
  }

  const supabase = await createClient();
  const {
    data: { user: authUser },
  } = await supabase.auth.getUser();

  if (!authUser) {
    redirect("/login");
  }

  const { data: member } = await supabase
    .from("members")
    .select("id,officer_role")
    .eq("user_id", authUser.id)
    .maybeSingle();

  if (!member) {
    redirect("/account");
  }

  const [{ data: currentRound }, { data: assignments }, { data: results }, { data: isLeader }] = await Promise.all([
    supabase.rpc("feedback_current_round"),
    supabase.rpc("my_feedback_assignments"),
    supabase.rpc("my_feedback_results"),
    supabase.rpc("is_leader"),
  ]);

  // Officers, plus anyone with past results — those stay with the person
  // reviewed even after they leave the position. Every rule is also
  // enforced by the database functions themselves.
  const isOfficer = Boolean(member.officer_role);
  if (!isOfficer && !results?.length) {
    redirect("/account");
  }

  const [{ data: progress }, { data: schedule }, { data: previews }, { data: config }] = isLeader
    ? await Promise.all([
        supabase.rpc("feedback_round_progress"),
        supabase.rpc("feedback_schedule"),
        supabase.rpc("feedback_form_previews"),
        supabase.rpc("feedback_config"),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }, { data: null }];

  return (
    <div>
      <section className={styles.hero}>
        <div className={styles.heroInner}>
          <Button as="a" href="/account" variant="inverse" size="sm" style={{ textDecoration: "none" }}>
            Back to my account
          </Button>
          <div className={styles.heroEyebrow}>Officers only</div>
          <h1 className={styles.heroTitle}>Leadership feedback</h1>
          <p className={styles.heroIntro}>{FEEDBACK_INTRO}</p>
        </div>
      </section>

      <section className={styles.main}>
        <div className={styles.mainInner}>
          <Card variant="plain" className={styles.privacy}>
            <span className={styles.privacyIcon}>
              <Icon name="eye-off" size={20} />
            </span>
            <div>
              {FEEDBACK_PRIVACY.map((line) => (
                <p key={line} className={styles.privacyText}>
                  {line}
                </p>
              ))}
            </div>
          </Card>

          {isOfficer ? <FeedbackForms round={currentRound?.[0] ?? null} assignments={assignments ?? []} /> : null}

          {isLeader ? <RoundManager progress={progress?.[0] ?? null} schedule={schedule ?? []} /> : null}

          {isLeader ? <FormPreviews previews={previews ?? []} /> : null}

          {isLeader && config ? <QuestionEditor config={config} /> : null}

          {results && results.length ? <FeedbackResults results={results} /> : null}
        </div>
      </section>
    </div>
  );
}
