const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parts(iso: string): [number, number, number] {
  const [y, m, d] = iso.split("-").map(Number);
  return [y, m, d];
}

/** "2019-08-02" -> "2 Aug 2019" (fixed month names, independent of locale). */
export function formatHeaderDate(iso: string): string {
  const [y, m, d] = parts(iso);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** Whole months from the header date to `today`, or null if the date is later. */
export function monthsBetween(iso: string, today: Date): number | null {
  const [y, m, d] = parts(iso);
  const ty = today.getFullYear();
  const tm = today.getMonth() + 1;
  const td = today.getDate();
  const months = (ty - y) * 12 + (tm - m) - (td < d ? 1 : 0);
  return months < 0 ? null : months;
}

/** "dormant 7 years", "dormant 1 year", "dormant 5 months", "dormant less than a month". */
export function dormancy(iso: string, today: Date = new Date()): string {
  const months = monthsBetween(iso, today);
  if (months === null) return "dated after today";
  if (months >= 12) {
    const years = Math.floor(months / 12);
    return `dormant ${years} year${years === 1 ? "" : "s"}`;
  }
  if (months >= 1) return `dormant ${months} month${months === 1 ? "" : "s"}`;
  return "dormant less than a month";
}

/** Short form for compact cells: "7y dormant", "5mo dormant", "<1mo dormant"; null if dated after today. */
export function shortDormancy(iso: string, today: Date = new Date()): string | null {
  const months = monthsBetween(iso, today);
  if (months === null) return null;
  if (months >= 12) return `${Math.floor(months / 12)}y dormant`;
  if (months >= 1) return `${months}mo dormant`;
  return "<1mo dormant";
}

/** "Today, 07:25", "Yesterday, 18:02", "3 Dec, 07:25" or "3 Dec 2025, 07:25", in local time. */
export function relativeTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown time";
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return `Today, ${time}`;
  if (diff === 1) return `Yesterday, ${time}`;
  const date = d.toLocaleDateString("en-GB", d.getFullYear() === now.getFullYear()
    ? { day: "numeric", month: "short" }
    : { day: "numeric", month: "short", year: "numeric" });
  return `${date}, ${time}`;
}
