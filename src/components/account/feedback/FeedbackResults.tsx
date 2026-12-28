import { Card } from "@/components/ui";
import { WRITTEN_QUESTIONS, formatDay } from "@/lib/leadership-feedback";
import styles from "./feedback.module.css";

export interface RoundResult {
  round_name: string;
  closed_at: string;
  leader_label: string;
  response_count: number;
  questions: string[];
  averages: Array<number | null>;
  keep_doing: string[];
  start_doing: string[];
  change_or_stop: string[];
}

export function FeedbackResults({ results }: { results: RoundResult[] }) {
  return (
    <div>
      <div className="sbc-eyebrow" style={{ marginBottom: 10 }}>
        About you
      </div>
      <h2 className={styles.blockTitle}>Your results</h2>
      <p className={styles.blockBody}>
        Shown once a round has closed with at least 3 responses. Written answers are in random order.
      </p>

      <div className={styles.stack}>
        {results.map((r) => {
          const written = [r.keep_doing, r.start_doing, r.change_or_stop];
          return (
            <Card key={`${r.round_name}-${r.closed_at}`} variant="plain">
              <div className={styles.resultHead}>
                <h3 className={styles.resultTitle}>{r.round_name}</h3>
                <span className={styles.resultMeta}>
                  As {r.leader_label} · {r.response_count} responses · closed {formatDay(r.closed_at)}
                </span>
              </div>

              <div className={styles.averages}>
                {r.questions.map((q, i) => {
                  const avg = r.averages[i];
                  return (
                    <div key={i} className={styles.averageRow}>
                      <div className={styles.averageQuestion}>{q}</div>
                      <div className={styles.averageBar} aria-hidden="true">
                        <span style={{ width: `${((avg ?? 0) / 5) * 100}%` }} />
                      </div>
                      <div className={styles.averageValue}>{avg === null ? "—" : Number(avg).toFixed(1)}</div>
                    </div>
                  );
                })}
              </div>

              {WRITTEN_QUESTIONS.map((w, i) => (
                <div key={w.key} className={styles.writtenGroup}>
                  <h4 className={styles.writtenTitle}>
                    {w.label}: {w.prompt}
                  </h4>
                  {written[i].length ? (
                    <ul className={styles.writtenList}>
                      {written[i].map((text, j) => (
                        <li key={j}>{text}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className={styles.writtenNone}>No answers.</p>
                  )}
                </div>
              ))}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
