import {
  CHARGEABILITY_LABEL, ROW_LABEL, FORECAST_PATH, cutoffFor, formatCutoff, getBulletin,
  isDate, latestBulletin, movement, rowsFor,
  type Bulletin, type Chargeability, type ChartKind, type Cutoff, type Row, type Section,
} from "./index";
import { SITE } from "../site";

// The comparison is public bulletin data only. Never accept a forecast result,
// email address, visitor date or browser URL as an input to a share.
export interface PublicComparison {
  category: string;
  country: string;
  before: { label: string; source: string };
  after: { label: string; source: string };
  lines: { title: string; before: string; after: string; change: string }[];
}

function usable(value: Cutoff | undefined) {
  if (value === "C" || value === "U") return true;
  if (!isDate(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

const labels = {
  ahead: "Moved forward", back: "Moved back", same: "No change",
  "now-current": "Now current", "now-unavailable": "Now unavailable",
  "now-dated": "Cutoff set", unknown: "Not listed",
};

function previousId(id: string) {
  const [y, m] = id.split("-").map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

export function publicComparison(
  section: Section, row: Row, country: Chargeability,
  current: Bulletin | null = latestBulletin(),
  prior: Bulletin | null = current ? getBulletin(previousId(current.id)) : null,
): PublicComparison | null {
  if (!current || !prior || prior.id !== previousId(current.id) || !current.verifiedAt || !prior.verifiedAt
    || !rowsFor(section).includes(row)) return null;
  const lines: PublicComparison["lines"] = [];
  const charts: [ChartKind, string][] = [["finalAction", "Final Action Date"], ["filing", "Date for Filing"]];
  for (const [chart, title] of charts) {
    const from = cutoffFor(prior, section, chart, row, country);
    const to = cutoffFor(current, section, chart, row, country);
    if (!usable(from) || !usable(to)) return null;
    lines.push({ title, before: formatCutoff(from), after: formatCutoff(to), change: labels[movement(from, to).kind] });
  }
  return {
    category: ROW_LABEL[row],
    country: CHARGEABILITY_LABEL[country],
    before: { label: prior.label, source: prior.sourceUrl },
    after: { label: current.label, source: current.sourceUrl },
    lines,
  };
}

export function shareComparison(card: PublicComparison) {
  return {
    title: `${card.category} · ${card.country} | Visa Bulletin`,
    text: [
      `${card.category} · ${card.country}`,
      `U.S. Visa Bulletin: ${card.before.label} → ${card.after.label}`,
      ...card.lines.map((line) => `${line.title}: ${line.before} → ${line.after} (${line.change})`),
      "Source: U.S. Department of State. Public cutoffs only, not a filing or approval decision.",
      "Check your category and get free monthly alerts:",
    ].join("\n"),
    url: SITE.url + FORECAST_PATH,
  };
}
