"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, Button, Card, Dialog, Input } from "@/components/ui";
import { createClient } from "@/lib/supabase/client";
import { ACADEMIC_CALENDAR_URL, TERMS, formatCloses, formatDay, schoolYearLabel } from "@/lib/leadership-feedback";
import { cx } from "@/lib/cx";
import { formatTyped, isoToTyped, typedToIso } from "@/lib/date-input";
import styles from "./feedback.module.css";

type Term = (typeof TERMS)[number]["term"];

/** One window of feedback_schedule(): six rows, this school year and next. */
export interface ScheduleRow {
  school_year_start: number;
  term: Term;
  opens_on: string | null;
  break_starts_on: string | null;
  closes_on: string | null;
  state: "empty" | "past" | "current" | "upcoming";
  round_status: "scheduled" | "open" | "closed" | null;
  confirmed: boolean;
}

interface Progress {
  round_name: string;
  kind: string;
  closes_at: string;
  submitted: number;
  assigned: number;
}

/** Dates as typed: MM/DD/YYYY, possibly incomplete. */
type WindowDraft = { opens_on: string; break_starts_on: string; closes_on: string };
type Result = PromiseLike<{ error: { message: string } | null }>;

const FIELDS = [
  ["opens_on", "Round opens"],
  ["break_starts_on", "Break starts"],
  ["closes_on", "Break ends (round closes)"],
] as const;

const draftOf = (row: ScheduleRow | undefined): WindowDraft => ({
  opens_on: isoToTyped(row?.opens_on ?? ""),
  break_starts_on: isoToTyped(row?.break_starts_on ?? ""),
  closes_on: isoToTyped(row?.closes_on ?? ""),
});

const isValidTyped = (typed: string) => typed === "" || typedToIso(typed) !== null;

/** What a window's chip says, and whether it's inactive (grayed out). */
function windowStatus(row: ScheduleRow | undefined, confirmed: boolean): { text: string; inactive: boolean } {
  if (!row || row.state === "empty") return { text: "No dates", inactive: false };
  if (row.round_status === "open") return { text: "Open now", inactive: false };
  if (row.round_status === "closed") return { text: "Closed", inactive: true };
  if (row.state === "past") return { text: "Break ended · won't open", inactive: true };
  if (row.round_status === "scheduled") return { text: "Scheduled", inactive: false };
  return { text: confirmed ? "Not scheduled yet" : "Needs confirming", inactive: false };
}

/**
 * A date typed as MM/DD/YYYY in a plain text field, so it looks the same in
 * every browser: empty shows the placeholder, never today's date.
 */
function DateField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const invalid = !focused && !isValidTyped(value);
  return (
    <Input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      label={label}
      placeholder="MM / DD / YYYY"
      maxLength={10}
      value={value}
      disabled={disabled}
      error={invalid ? "Enter a real date as MM/DD/YYYY." : undefined}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => onChange(formatTyped(e.target.value))}
    />
  );
}

function YearCard({
  year,
  current,
  rows,
  run,
  busy,
}: {
  year: number;
  current: boolean;
  rows: ScheduleRow[];
  run: (action: () => Result, ok: string) => Promise<boolean>;
  busy: boolean;
}) {
  const confirmed = rows.some((r) => r.confirmed);
  const rowFor = (term: Term) => rows.find((r) => r.term === term);
  const initial = () => ({
    fall: draftOf(rowFor("fall")),
    christmas: draftOf(rowFor("christmas")),
    spring: draftOf(rowFor("spring")),
  });
  const [drafts, setDrafts] = useState<Record<Term, WindowDraft>>(initial);

  // Fresh data after a save (router.refresh) resets the draft.
  const [seenRows, setSeenRows] = useState(rows);
  if (seenRows !== rows) {
    setSeenRows(rows);
    setDrafts(initial());
  }

  // A window whose round has opened (or closed) is fixed.
  const locked = (term: Term) => {
    const status = rowFor(term)?.round_status;
    return status === "open" || status === "closed";
  };
  const changed = TERMS.filter(({ term }) => JSON.stringify(drafts[term]) !== JSON.stringify(draftOf(rowFor(term))));
  const allValid = changed.every(({ term }) => Object.values(drafts[term]).every(isValidTyped));
  const needsConfirming = rows.some((r) => r.state === "upcoming" && !r.round_status);
  const settled = confirmed && !needsConfirming;

  const save = () =>
    run(
      () =>
        createClient().rpc("save_feedback_schedule", {
          p_school_year_start: year,
          p_windows: changed
            .filter(({ term }) => !locked(term))
            .map(({ term }) => ({
              term,
              opens_on: typedToIso(drafts[term].opens_on) ?? "",
              break_starts_on: typedToIso(drafts[term].break_starts_on) ?? "",
              closes_on: typedToIso(drafts[term].closes_on) ?? "",
            })),
        }),
      "Dates saved.",
    );

  const confirm = () =>
    run(
      () => createClient().rpc("confirm_feedback_schedule", { p_school_year_start: year }),
      `${schoolYearLabel(year)} is confirmed. Its upcoming rounds are scheduled.`,
    );

  return (
    <Card variant="plain">
      <div className={styles.resultHead}>
        <h3 className={styles.resultTitle}>
          {schoolYearLabel(year)} {current ? "· this year" : "· next year"}
        </h3>
        {settled ? (
          <Badge tone="success" icon="check-circle">
            Confirmed
          </Badge>
        ) : (
          <Badge tone="warning">Not confirmed</Badge>
        )}
      </div>

      {TERMS.map(({ term, label }) => {
        const status = windowStatus(rowFor(term), settled);
        return (
          <fieldset key={term} className={cx(styles.window, status.inactive && styles.windowInactive)}>
            <legend className={styles.windowLegend}>
              {label}
              <span className={styles.windowLocked}> · {status.text}</span>
            </legend>
            <div className={styles.windowFields}>
              {FIELDS.map(([field, fieldLabel]) => (
                <DateField
                  key={field}
                  label={fieldLabel}
                  value={drafts[term][field]}
                  disabled={locked(term) || busy}
                  onChange={(value) => setDrafts((d) => ({ ...d, [term]: { ...d[term], [field]: value } }))}
                />
              ))}
            </div>
          </fieldset>
        );
      })}

      <div className={styles.formActions}>
        <Button variant="outline" onClick={save} disabled={busy || changed.length === 0 || !allValid}>
          Save dates
        </Button>
        <Button onClick={confirm} disabled={busy || changed.length > 0 || settled}>
          Confirm {schoolYearLabel(year)}
        </Button>
        {changed.length > 0 ? (
          <Button variant="ghost" onClick={() => setDrafts(initial())} disabled={busy}>
            Undo
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

export function RoundManager({ progress, schedule }: { progress: Progress | null; schedule: ScheduleRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const run = async (action: () => Result, ok: string) => {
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

  const years = [...new Set(schedule.map((r) => r.school_year_start))].sort();
  const scheduled = schedule.filter((r) => r.round_status === "scheduled");

  const openExtra = () =>
    run(() => createClient().rpc("open_extra_feedback_round"), "Extra round opened.").then(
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

        <p className={styles.sideBody} style={{ margin: 0 }}>
          Each round opens at least two weeks before its break and closes at 11:59 pm ET on the break&apos;s last day.
          Upcoming rounds open only once their year is confirmed. You can record past windows too; they&apos;re grayed
          out and never open. Take the dates from the{" "}
          <a href={ACADEMIC_CALENDAR_URL} target="_blank" rel="noopener noreferrer">
            academic calendar
          </a>
          .
        </p>

        {years.map((year, i) => (
          <YearCard
            key={year}
            year={year}
            current={i === 0}
            rows={schedule.filter((r) => r.school_year_start === year)}
            run={run}
            busy={busy}
          />
        ))}

        {scheduled.length ? (
          <Card variant="sunken">
            <div className={styles.windowLegend}>Scheduled</div>
            <ul className={styles.upcoming}>
              {scheduled.map((s) => (
                <li key={`${s.school_year_start}-${s.term}`}>
                  {TERMS.find((t) => t.term === s.term)?.label} {schoolYearLabel(s.school_year_start)}:{" "}
                  {formatDay(`${s.opens_on}T12:00:00Z`)} – {formatDay(`${s.closes_on}T12:00:00Z`)}
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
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
          The round closes at 11:59 pm ET on its 14th day (today is day 1), or sooner once every form is in. Nobody can
          close it early or extend it.
        </p>
      </Dialog>
    </div>
  );
}
