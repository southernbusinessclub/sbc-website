"use client";

import { useState } from "react";
import { Badge, Button, Card } from "@/components/ui";
import { LeaderForm, RATING_INSTRUCTIONS } from "./FeedbackForms";
import styles from "./feedback.module.css";

export interface FormPreview {
  leader_name: string;
  leader_label: string;
  position_name: string;
  questions: string[];
  source: "open" | "next";
}

/** View-only copies of every leader's form, exactly as reviewers see them. */
export function FormPreviews({ previews }: { previews: FormPreview[] }) {
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div>
      <div className="sbc-eyebrow" style={{ marginBottom: 10 }}>
        President &amp; Vice Presidents
      </div>
      <h2 className={styles.blockTitle}>The forms</h2>
      <p className={styles.blockBody}>
        What reviewers see for each leader. You can click through a form, but nothing is saved.
      </p>

      <div className={styles.stack}>
        {previews.length === 0 ? (
          <Card variant="sunken">
            <p className={styles.empty}>No one holds a leader role yet.</p>
          </Card>
        ) : null}
        {previews.map((p) => {
          const key = `${p.leader_label}-${p.leader_name}`;
          return (
            <Card key={key} variant="plain" padding="0" className={styles.formCard}>
              <div className={styles.formHead}>
                <div>
                  <div className={styles.leaderName}>{p.leader_name}</div>
                  <div className={styles.leaderRole}>
                    {p.position_name} · {p.questions.length} ratings
                  </div>
                </div>
                {open === key ? (
                  <Badge tone="neutral" icon="eye-off">
                    Preview
                  </Badge>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setOpen(key)}>
                    View form
                  </Button>
                )}
              </div>
              {open === key ? (
                <>
                  <p className={styles.previewNote}>
                    {p.source === "open" ? "As reviewers see it in the open round. " : "As the next round will ask. "}
                    {RATING_INSTRUCTIONS}
                  </p>
                  <LeaderForm
                    formKey={`preview-${key}`}
                    leaderName={p.leader_name}
                    questions={p.questions}
                    onCancel={() => setOpen(null)}
                  />
                </>
              ) : null}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
