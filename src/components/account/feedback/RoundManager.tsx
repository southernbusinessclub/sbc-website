"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Card, Dialog, Input } from "@/components/ui";
import { createClient } from "@/lib/supabase/client";
import { ACADEMIC_CALENDAR_URL, TERMS, formatCloses, formatDay, schoolYearLabel } from "@/lib/leadership-feedback";
import styles from "./feedback.module.css";

type Term = (typeof TERMS)[number]["term"];

export interface ScheduleRow {
  school_year_start: number;
  term: Term;
  opens_on: string;
  break_starts_on: string;
  closes_on: string;
  confirmed: boolean;
  round_opened: boolean;
}

interface Progress {
  round_name: string;
  kind: string;
  closes_at: string;
  submitted: number;
  assigned: number;
}

type WindowDraft = { opens_on: string; break_starts_on: string; closes_on: string };

/** The school year that still needs its dates: this one if unconfirmed, otherwise the next. */
function yearToSet(schedule: ScheduleRow[]): number {
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const current = now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  const confirmed = new Set(schedule.filter((s) => s.confirmed).map((s) => s.school_year_start));
  return confirmed.has(current) ? current + 1 : current;
}

export function RoundManager({ progress, schedule }: { progress: Progress | null; schedule: ScheduleRow[] }) {
  const router = useRouter();
  const year = yearToSet(schedule);
  const existing = schedule.filter((s) => s.school_year_start === year);
  const yearConfirmed = existing.some((s) => s.confirmed);

  const [drafts, setDrafts] = useState<Record<Term, WindowDraft>>(() => {
    const blank = { opens_on: "", break_starts_on: "", closes_on: "" };
    const pick = (term: Term) => {
      const row = existing.find((s) => s.term === term);
      return row ? { opens_on: row.opens_on, break_starts_on: row.break_starts_on, closes_on: row.closes_on } : blank;
    };
    return { fall: pick("fall"), christmas: pick("christmas"), spring: pick("spring") };
  });
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const run = async (action: () => PromiseLike<{ error: { message: string } | null }>, ok: string) => {
    setBusy(true);
    setMessage(null);
    const { error } = await action();
    setBusy(false);
    if (error) {
      setMessage({ tone: "error", text: error.message });
      return false;
    }
    setMessage({ tone: "ok", text: ok });
    router.refresh();
    return true;
  };

  const supabase = createClient();
  const editable = (term: Term) => !existing.find((s) => s.term === term)?.round_opened;
  const allFilled = TERMS.every(({ term }) => Object.values(drafts[term]).every(Boolean));

  const save = () =>
    run(
      () =>
        supabase.rpc("save_feedback_schedule", {
          p_school_year_start: year,
          p_windows: TERMS.filter(({ term }) => editable(term)).map(({ term }) => ({ term, ...drafts[term] })),
        }),
      "Dates saved. Confirm them to schedule the rounds.",
    ).then((ok) => ok && setDirty(false));

  const confirmYear = () =>
    run(
      () => supabase.rpc("confirm_feedback_schedule", { p_school_year_start: year }),
      `${schoolYearLabel(year)} rounds are scheduled.`,
    );

  const openExtra = () =>
    run(() => supabase.rpc("open_extra_feedback_round"), "Extra round opened. Officers will get an email shortly.").then(
      (ok) => ok && setConfirmOpen(false),
    );

  return (
    <div>
      <div className="sbc-eyebrow" style={{ marginBottom: 10 }}>
        President &amp; Vice Presidents
      </div>
      <h2 className={styles.blockTitle}>Rounds</h2>
      {message ? (
        <p role="status" className={message.tone === "error" ? styles.error : styles.success}>
          {message.text}
        </p>
      ) : null}

      <div className={styles.stack}>
        <Card variant="brand">
          {progress ? (
            <>
              <div className={styles.progressLabel}>{progress.round_name}</div>
              <div className={styles.progressValue}>
                {progress.submitted} of {progress.assigned}
              </div>
              <p className={styles.progressBody}>
                forms in across all officers. Closes {formatCloses(progress.closes_at)}, or sooner once every form is in.
              </p>
            </>
          ) : (
            <>
              <div className={styles.progressLabel}>No round open</div>
              <p className={styles.progressBody}>
                You can open an extra round. It runs two weeks, closing at 11:59 pm ET on its 14th day, and can&apos;t
                overlap a scheduled round. Once open it can&apos;t be closed early or extended.
              </p>
              <Button variant="secondary" size="sm" onClick={() => setConfirmOpen(true)} disabled={busy}>
                Open an extra round
              </Button>
            </>
          )}
        </Card>

        <Card variant="plain">
          <div className={styles.resultHead}>
            <h3 className={styles.resultTitle}>{schoolYearLabel(year)} dates</h3>
            {yearConfirmed && !dirty ? (
              <Badge tone="success" icon="check-circle">
                Confirmed
              </Badge>
            ) : (
              <Badge tone="warning">Not confirmed</Badge>
            )}
          </div>
          <p className={styles.sideBody}>
            Each round opens at least two weeks before the break and closes at 11:59 pm ET on the break&apos;s last day.
            Rounds only open once the year is confirmed. Take the dates from the{" "}
            <a href={ACADEMIC_CALENDAR_URL} target="_blank" rel="noopener noreferrer">
              academic calendar
            </a>
            .
          </p>

          {TERMS.map(({ term, label }) => (
            <fieldset key={term} className={styles.window} disabled={!editable(term)}>
              <legend className={styles.windowLegend}>
                {label}
                {!editable(term) ? <span className={styles.windowLocked}> · already opened</span> : null}
              </legend>
              <div className={styles.windowFields}>
                {(
                  [
                    ["opens_on", "Round opens"],
                    ["break_starts_on", "Break starts"],
                    ["closes_on", "Break ends (round closes)"],
                  ] as const
                ).map(([field, fieldLabel]) => (
                  <Input
                    key={field}
                    type="date"
                    label={fieldLabel}
                    value={drafts[term][field]}
                    onChange={(e) => {
                      setDrafts((d) => ({ ...d, [term]: { ...d[term], [field]: e.target.value } }));
                      setDirty(true);
                    }}
                  />
                ))}
              </div>
            </fieldset>
          ))}

          <div className={styles.formActions}>
            <Button variant="outline" onClick={save} disabled={busy || !allFilled || !dirty}>
              Save dates
            </Button>
            <Button onClick={confirmYear} disabled={busy || dirty || existing.length < 3 || yearConfirmed}>
              Confirm {schoolYearLabel(year)}
            </Button>
          </div>

          {schedule.some((s) => s.confirmed && !s.round_opened) ? (
            <ul className={styles.upcoming}>
              {schedule
                .filter((s) => s.confirmed && !s.round_opened)
                .map((s) => (
                  <li key={`${s.school_year_start}-${s.term}`}>
                    {TERMS.find((t) => t.term === s.term)?.label}: {formatDay(`${s.opens_on}T12:00:00Z`)} –{" "}
                    {formatDay(`${s.closes_on}T12:00:00Z`)}
                  </li>
                ))}
            </ul>
          ) : null}
        </Card>
      </div>

      <Dialog
        open={confirmOpen}
        title="Open an extra round?"
        onClose={() => setConfirmOpen(false)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button onClick={openExtra} disabled={busy}>
              Open the round
            </Button>
          </>
        }
      >
        <p style={{ margin: 0 }}>
          Every assigned officer gets an email. The round closes at 11:59 pm ET on its 14th day (today is day 1), or
          sooner once every form is in. Nobody can close it early or extend it.
        </p>
      </Dialog>
    </div>
  );
}
