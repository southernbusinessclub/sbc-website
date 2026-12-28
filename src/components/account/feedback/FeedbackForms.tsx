"use client";

import { useState } from "react";
import { Badge, Button, Card, Textarea } from "@/components/ui";
import { createClient } from "@/lib/supabase/client";
import { WRITTEN_QUESTIONS, formatCloses } from "@/lib/leadership-feedback";
import styles from "./feedback.module.css";

export interface Assignment {
  assignment_id: string;
  round_name: string;
  closes_at: string;
  leader_name: string;
  leader_label: string;
  questions: string[];
  submitted: boolean;
}

const SCALE = [
  { value: 1, label: "1" },
  { value: 2, label: "2" },
  { value: 3, label: "3" },
  { value: 4, label: "4" },
  { value: 5, label: "5" },
  // Stored as 0 and left out of averages.
  { value: 0, label: "Not sure" },
];

export const RATING_INSTRUCTIONS =
  "Rate each statement from 1 (rarely) to 5 (consistently). Choose “Not sure” if you haven't seen enough to say.";

export function FeedbackForms({
  round,
  assignments,
}: {
  round: { round_name: string; closes_at: string } | null;
  assignments: Assignment[];
}) {
  const [submitted, setSubmitted] = useState<Record<string, boolean>>(
    Object.fromEntries(assignments.map((a) => [a.assignment_id, a.submitted])),
  );
  const [open, setOpen] = useState<string | null>(null);

  if (!round) {
    return (
      <Card variant="sunken">
        <p className={styles.empty}>No feedback round is open.</p>
      </Card>
    );
  }

  const remaining = assignments.filter((a) => !submitted[a.assignment_id]).length;

  return (
    <div>
      <div className="sbc-eyebrow" style={{ marginBottom: 10 }}>
        {round.round_name} · closes {formatCloses(round.closes_at)}
      </div>
      <h2 className={styles.blockTitle}>Your forms</h2>
      <p className={styles.blockBody}>
        {assignments.length === 0
          ? "You don't have anyone to review this round."
          : remaining === 0
            ? "All done. Thank you."
            : RATING_INSTRUCTIONS}
      </p>

      <div className={styles.stack}>
        {assignments.map((a) => (
          <Card key={a.assignment_id} variant="plain" padding="0" className={styles.formCard}>
            <div className={styles.formHead}>
              <div>
                <div className={styles.leaderName}>{a.leader_name}</div>
                <div className={styles.leaderRole}>{a.leader_label}</div>
              </div>
              {submitted[a.assignment_id] ? (
                <Badge tone="success" icon="check-circle">
                  Submitted
                </Badge>
              ) : open === a.assignment_id ? null : (
                <Button size="sm" onClick={() => setOpen(a.assignment_id)}>
                  Give feedback
                </Button>
              )}
            </div>
            {open === a.assignment_id && !submitted[a.assignment_id] ? (
              <LeaderForm
                formKey={a.assignment_id}
                leaderName={a.leader_name}
                questions={a.questions}
                onCancel={() => setOpen(null)}
                onSubmit={async (answers) => {
                  const { error } = await createClient().rpc("submit_leader_feedback", {
                    p_assignment_id: a.assignment_id,
                    p_ratings: answers.ratings,
                    p_keep_doing: answers.keep,
                    p_start_doing: answers.start,
                    p_change_or_stop: answers.change,
                  });
                  if (error) return error.message;
                  setSubmitted((s) => ({ ...s, [a.assignment_id]: true }));
                  setOpen(null);
                  return null;
                }}
              />
            ) : null}
          </Card>
        ))}
      </div>
    </div>
  );
}

interface Answers {
  ratings: number[];
  keep: string;
  start: string;
  change: string;
}

/**
 * One leader's form, as reviewers see it. Without onSubmit it's a preview:
 * the controls work so the form can be tried, but there is no way to save.
 */
export function LeaderForm({
  formKey,
  leaderName,
  questions,
  onCancel,
  onSubmit,
}: {
  formKey: string;
  leaderName: string;
  questions: string[];
  onCancel: () => void;
  onSubmit?: (answers: Answers) => Promise<string | null>;
}) {
  const [ratings, setRatings] = useState<Array<number | null>>(questions.map(() => null));
  const [written, setWritten] = useState({ keep: "", start: "", change: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const complete = ratings.every((r) => r !== null);
  const preview = !onSubmit;

  const submit = async () => {
    if (!onSubmit) return;
    setSaving(true);
    setError(null);
    const message = await onSubmit({ ratings: ratings as number[], ...written });
    setSaving(false);
    if (message) setError(message);
  };

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        if (complete && !saving) void submit();
      }}
    >
      {questions.map((q, i) => (
        <fieldset key={i} className={styles.question}>
          <legend className={styles.questionText}>
            <span className={styles.questionNumber}>{i + 1}</span>
            {q}
          </legend>
          <div className={styles.scaleEnds} aria-hidden="true">
            <span>Rarely</span>
            <span>Consistently</span>
          </div>
          <div className={styles.scale}>
            {SCALE.map((s) => (
              <label key={s.value} className={styles.scaleOption} data-checked={ratings[i] === s.value || undefined}>
                <input
                  type="radio"
                  name={`${formKey}-q${i + 1}`}
                  value={s.value}
                  checked={ratings[i] === s.value}
                  onChange={() => setRatings((r) => r.map((v, j) => (j === i ? s.value : v)))}
                  required={!preview}
                />
                {s.label}
              </label>
            ))}
          </div>
        </fieldset>
      ))}

      {WRITTEN_QUESTIONS.map((w) => (
        <Textarea
          key={w.key}
          label={`${w.label}: ${w.prompt}`}
          hint="Optional"
          rows={3}
          maxLength={2000}
          value={written[w.key]}
          onChange={(e) => setWritten((prev) => ({ ...prev, [w.key]: e.target.value }))}
        />
      ))}

      {error ? <p className={styles.error}>{error}</p> : null}

      <div className={styles.formActions}>
        {preview ? (
          <>
            <Button type="button" variant="outline" onClick={onCancel}>
              Close preview
            </Button>
            <span className={styles.hint}>Preview only. Nothing you choose here is saved.</span>
          </>
        ) : (
          <>
            <Button type="submit" disabled={!complete || saving}>
              {saving ? "Submitting…" : `Submit feedback for ${leaderName.split(" ")[0]}`}
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            {!complete ? (
              <span className={styles.hint}>
                Answer all {questions.length} ratings to submit. You can only submit once.
              </span>
            ) : null}
          </>
        )}
      </div>
    </form>
  );
}
