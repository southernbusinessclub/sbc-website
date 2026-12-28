export const FEEDBACK_PATH = "/account/leadership-feedback";
export const SITE_URL = "https://www.saubusinessclub.com";
export const ACADEMIC_CALENDAR_URL =
  "https://www.southern.edu/administration/academic-administration/docs/Academic_Calendar_2025-2030.pdf";

export const FEEDBACK_INTRO = "Be honest, specific and kind. Describe what you saw and what would help.";

export const FEEDBACK_PRIVACY = [
  "Leaders can't see who wrote what in the app. The site's database admin has technical access to the system. Specific details or writing style may identify you.",
  "Some leaders have only 3 reviewers, so they may be able to tell who wrote what.",
];

export const WRITTEN_QUESTIONS = [
  { key: "keep", label: "Keep doing", prompt: "What works well?" },
  { key: "start", label: "Start doing", prompt: "What is missing?" },
  { key: "change", label: "Change or stop", prompt: "What gets in the way? Give an example." },
] as const;

export const TERMS = [
  { term: "fall", label: "Fall break" },
  { term: "christmas", label: "Christmas break" },
  { term: "spring", label: "Spring break" },
] as const;

const ET = "America/New_York";

/**
 * A round's closing moment for display. Scheduled rounds store the exclusive
 * midnight after their last day, so step back a minute to show "11:59 pm".
 */
export function formatCloses(closesAtIso: string): string {
  const d = new Date(new Date(closesAtIso).getTime() - 60_000);
  const day = d.toLocaleDateString("en-US", { timeZone: ET, weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: ET, hour: "numeric", minute: "2-digit" }).toLowerCase();
  return `${day}, ${time} ET`;
}

export function formatDay(dateIso: string): string {
  return new Date(dateIso).toLocaleDateString("en-US", { timeZone: ET, month: "short", day: "numeric", year: "numeric" });
}

export function schoolYearLabel(start: number): string {
  return `${start}–${String(start + 1).slice(2)}`;
}
