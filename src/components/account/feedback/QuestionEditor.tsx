"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, Card, Checkbox, IconButton, Input, Textarea } from "@/components/ui";
import { createClient } from "@/lib/supabase/client";
import type { FeedbackConfig } from "@/lib/supabase/types";
import styles from "./feedback.module.css";

type DraftQuestion = { key: string; id?: string; leader_position: string | null; text: string };

const pairKey = (reviewer: string, leader: string) => `${reviewer}|${leader}`;
const MIN_RESPONSES = 3;

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function QuestionEditor({ config }: { config: FeedbackConfig }) {
  const router = useRouter();
  const leaders = config.positions.filter((p) => p.leads);
  const initialQuestions = useMemo(
    () => config.questions.map((q) => ({ key: q.id, id: q.id, leader_position: q.leader_position, text: q.text })),
    [config.questions],
  );
  const initialPairs = useMemo(
    () => new Set(config.pairs.map((p) => pairKey(p.reviewer_position, p.leader_position))),
    [config.pairs],
  );

  const [questions, setQuestions] = useState<DraftQuestion[]>(initialQuestions);
  const [pairs, setPairs] = useState<Set<string>>(initialPairs);
  const [newText, setNewText] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "ok"; text: string } | null>(null);
  const [showAllLog, setShowAllLog] = useState(false);

  // After a save, router.refresh() hands in fresh config (with the server's
  // ids for new questions): start the draft over from it.
  const [seenConfig, setSeenConfig] = useState(config);
  if (seenConfig !== config) {
    setSeenConfig(config);
    setQuestions(initialQuestions);
    setPairs(initialPairs);
  }

  const dirty =
    JSON.stringify(questions.map(({ id, leader_position, text }) => [id, leader_position, text])) !==
      JSON.stringify(initialQuestions.map(({ id, leader_position, text }) => [id, leader_position, text])) ||
    pairs.size !== initialPairs.size ||
    [...pairs].some((p) => !initialPairs.has(p));

  const scopes: Array<{ key: string | null; title: string; detail: string }> = [
    { key: null, title: "Asked about every leader", detail: "Shown first on every form." },
    ...leaders.map((l) => ({
      key: l.key,
      title: `Only about the ${l.name}`,
      detail: l.holders.length ? `Currently ${l.holders.map((h) => h.name).join(", ")}.` : "Nobody holds this position.",
    })),
  ];

  const scopeQuestions = (scope: string | null) => questions.filter((q) => q.leader_position === scope);

  const move = (q: DraftQuestion, dir: -1 | 1) => {
    const same = scopeQuestions(q.leader_position);
    const i = same.indexOf(q);
    const swap = same[i + dir];
    if (!swap) return;
    setQuestions((all) => {
      const next = [...all];
      const a = next.indexOf(q);
      const b = next.indexOf(swap);
      [next[a], next[b]] = [next[b], next[a]];
      return next;
    });
  };

  const add = (scope: string | null) => {
    const text = (newText[scope ?? ""] ?? "").trim();
    if (!text) return;
    setQuestions((all) => [...all, { key: `new-${crypto.randomUUID()}`, leader_position: scope, text }]);
    setNewText((t) => ({ ...t, [scope ?? ""]: "" }));
  };

  const togglePair = (reviewer: string, leader: string) =>
    setPairs((all) => {
      const next = new Set(all);
      const k = pairKey(reviewer, leader);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  /** Distinct people who'd review each holder of a leading position, never counting themselves. */
  const reviewerWarnings = leaders.flatMap((l) => {
    const reviewerPositions = config.positions.filter((p) => pairs.has(pairKey(p.key, l.key)));
    if (reviewerPositions.length === 0) {
      return [`Nobody reviews the ${l.name}, so they won't be in rounds.`];
    }
    return l.holders.flatMap((holder) => {
      const reviewers = new Set(
        reviewerPositions.flatMap((p) => p.holders.map((h) => h.id)).filter((id) => id !== holder.id),
      );
      return reviewers.size < MIN_RESPONSES
        ? [
            `${holder.name} (${l.name}) would have ${reviewers.size} reviewer${reviewers.size === 1 ? "" : "s"}. ` +
              `Results need at least ${MIN_RESPONSES} responses, so they couldn't see any.`,
          ]
        : [];
    });
  });

  const save = async () => {
    setBusy(true);
    setMessage(null);
    const { data, error } = await createClient().rpc("save_feedback_config", {
      p_questions: questions.map(({ id, leader_position, text }) => ({ id, leader_position, text: text.trim() })),
      p_pairs: [...pairs].map((p) => {
        const [reviewer_position, leader_position] = p.split("|");
        return { reviewer_position, leader_position };
      }),
    });
    setBusy(false);
    if (error) {
      setMessage({ tone: "error", text: error.message });
      return;
    }
    setMessage({
      tone: "ok",
      text: !data?.changed
        ? "Nothing changed."
        : data.applied_to_open_round
          ? "Saved. The open round now uses these, since nobody has responded yet."
          : "Saved. These apply from the next round.",
    });
    router.refresh();
  };

  const roundNote = config.open_round
    ? config.open_round.has_responses
      ? `${config.open_round.name} already has responses, so changes apply from the next round.`
      : `${config.open_round.name} has no responses yet, so saving also updates it. After its first response, changes wait for the next round.`
    : "Changes apply to the next round that opens.";

  const log = showAllLog ? config.log : config.log.slice(0, 8);

  return (
    <div>
      <div className="sbc-eyebrow" style={{ marginBottom: 10 }}>
        President &amp; Vice Presidents
      </div>
      <h2 className={styles.blockTitle}>Questions and reviewers</h2>
      <p className={styles.blockBody}>
        {roundNote} Results always need at least {MIN_RESPONSES} responses, and nobody reviews themselves. Every change
        is logged below with who made it.
      </p>

      <div className={styles.stack}>
        {scopes.map((scope) => {
          const list = scopeQuestions(scope.key);
          return (
            <Card key={scope.key ?? "all"} variant="plain">
              <h3 className={styles.resultTitle}>{scope.title}</h3>
              <p className={styles.sideBody}>{scope.detail}</p>
              <ol className={styles.editList}>
                {list.map((q, i) => (
                  <li key={q.key} className={styles.editRow}>
                    <span className={styles.questionNumber}>{i + 1}</span>
                    <Textarea
                      aria-label={`Question ${i + 1}`}
                      rows={2}
                      value={q.text}
                      maxLength={200}
                      wrapStyle={{ minWidth: 0 }}
                      onChange={(e) =>
                        setQuestions((all) => all.map((x) => (x === q ? { ...x, text: e.target.value } : x)))
                      }
                    />
                    <span className={styles.editButtons}>
                      <IconButton icon="chevron-up" label="Move up" size="sm" variant="ghost" disabled={i === 0} onClick={() => move(q, -1)} />
                      <IconButton
                        icon="chevron-down"
                        label="Move down"
                        size="sm"
                        variant="ghost"
                        disabled={i === list.length - 1}
                        onClick={() => move(q, 1)}
                      />
                      <IconButton
                        icon="x"
                        label="Remove question"
                        size="sm"
                        variant="ghost"
                        onClick={() => setQuestions((all) => all.filter((x) => x !== q))}
                      />
                    </span>
                  </li>
                ))}
              </ol>
              <div className={styles.editAdd}>
                <Input
                  aria-label="New question"
                  placeholder="Add a question"
                  maxLength={200}
                  value={newText[scope.key ?? ""] ?? ""}
                  wrapStyle={{ flex: 1, minWidth: 0 }}
                  onChange={(e) => setNewText((t) => ({ ...t, [scope.key ?? ""]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      add(scope.key);
                    }
                  }}
                />
                <Button variant="outline" size="sm" onClick={() => add(scope.key)}>
                  Add
                </Button>
              </div>
            </Card>
          );
        })}

        {leaders.map((l) => (
          <Card key={`pairs-${l.key}`} variant="plain">
            <h3 className={styles.resultTitle}>Who reviews the {l.name}</h3>
            <div className={styles.pairGrid}>
              {config.positions
                .filter((p) => p.key !== l.key)
                .map((p) => (
                  <Checkbox
                    key={p.key}
                    label={p.name}
                    description={p.holders.length ? p.holders.map((h) => h.name).join(", ") : "Nobody holds this"}
                    checked={pairs.has(pairKey(p.key, l.key))}
                    onChange={() => togglePair(p.key, l.key)}
                  />
                ))}
            </div>
          </Card>
        ))}

        {reviewerWarnings.length ? (
          <div className={styles.warning} role="status">
            {reviewerWarnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        ) : null}

        {message ? (
          <p role="status" className={message.tone === "error" ? styles.error : styles.success}>
            {message.text}
          </p>
        ) : null}

        <div className={styles.formActions}>
          <Button onClick={save} disabled={busy || !dirty}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
          <Button
            variant="ghost"
            disabled={busy || !dirty}
            onClick={() => {
              setQuestions(initialQuestions);
              setPairs(initialPairs);
              setMessage(null);
            }}
          >
            Undo changes
          </Button>
        </div>

        <Card variant="plain">
          <h3 className={styles.resultTitle}>Change log</h3>
          <p className={styles.sideBody}>Positions, questions and reviewers, newest first. Only the President and Vice Presidents see this.</p>
          {log.length === 0 ? (
            <p className={styles.writtenNone}>No changes yet.</p>
          ) : (
            <ul className={styles.logList}>
              {log.map((entry, i) => (
                <li key={i}>
                  <span className={styles.logMeta}>
                    {formatWhen(entry.changed_at)} · {entry.by}
                  </span>
                  {entry.what}
                </li>
              ))}
            </ul>
          )}
          {config.log.length > 8 ? (
            <Button variant="ghost" size="sm" onClick={() => setShowAllLog((s) => !s)}>
              {showAllLog ? "Show fewer" : `Show all ${config.log.length}`}
            </Button>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
