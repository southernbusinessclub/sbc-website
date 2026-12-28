import { timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { ACADEMIC_CALENDAR_URL, FEEDBACK_PATH, SITE_URL, formatCloses, schoolYearLabel } from "@/lib/leadership-feedback";

// Called every 10 minutes by pg_cron (supabase/migrations/*_leadership_feedback_cron.sql).
// Sends leadership-feedback emails that are due. Never reads the request body,
// and never logs recipients — only batch keys and counts.

const FROM = "SBC Leadership Feedback <feedback@saubusinessclub.com>";

type Due = {
  batch_key: string;
  kind: "opened" | "reminder" | "schedule";
  email: string;
  first_name: string;
  round_name: string | null;
  closes_at: string | null;
  school_year_start: number | null;
};

function authorized(request: Request): boolean {
  const secret = process.env.FEEDBACK_CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function compose(d: Due): { subject: string; text: string } {
  const link = `${SITE_URL}${FEEDBACK_PATH}`;
  if (d.kind === "schedule") {
    const year = schoolYearLabel(d.school_year_start!);
    return {
      subject: `Set the ${year} leadership feedback dates`,
      text: `Hi ${d.first_name},\n\nThe ${year} leadership feedback rounds aren't confirmed yet, so none of them will open. Check the academic calendar and enter the fall, Christmas and spring windows:\n\n${link}\n\nAcademic calendar: ${ACADEMIC_CALENDAR_URL}\n\nYou'll get this reminder weekly until the dates are confirmed.`,
    };
  }
  const closes = formatCloses(d.closes_at!);
  if (d.kind === "opened") {
    return {
      subject: `Leadership feedback is open until ${closes}`,
      text: `Hi ${d.first_name},\n\nThe ${d.round_name} leadership feedback round is open. It takes about five minutes per leader and closes ${closes}.\n\n${link}`,
    };
  }
  return {
    subject: `Reminder: leadership feedback closes ${closes}`,
    text: `Hi ${d.first_name},\n\nYou still have leadership feedback to give for ${d.round_name}. The round closes ${closes} and can't be extended.\n\n${link}`,
  };
}

async function send(to: string, subject: string, text: string): Promise<boolean> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], subject, text }),
  });
  return res.ok;
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("feedback_emails_due");
  if (error) {
    return Response.json({ error: "feedback_emails_due failed" }, { status: 500 });
  }

  const batches = new Map<string, Due[]>();
  for (const row of (data ?? []) as Due[]) {
    batches.set(row.batch_key, [...(batches.get(row.batch_key) ?? []), row]);
  }

  // Anything other than "live" is a dry run: nothing is sent or marked sent.
  const live = process.env.FEEDBACK_EMAIL_MODE === "live" && Boolean(process.env.RESEND_API_KEY);
  const summary: Array<{ batch: string; recipients: number; sent: number }> = [];

  for (const [batch, rows] of batches) {
    let sent = 0;
    if (live) {
      for (const row of rows) {
        const { subject, text } = compose(row);
        if (await send(row.email, subject, text)) sent++;
      }
      if (sent === rows.length) {
        await admin.rpc("feedback_mark_email_sent", { p_batch_key: batch });
      }
    }
    summary.push({ batch, recipients: rows.length, sent });
  }

  return Response.json({ mode: live ? "live" : "dry-run", batches: summary });
}
