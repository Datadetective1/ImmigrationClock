// =============================================================================
// HISTORICAL ARCHIVE + CHANGE TRACKING.
//
// Reads the growing archive in src/lib/generated/history.json (seeded by
// scripts/backfill-history.mjs, appended on every refresh) and exposes the
// series plus month-over-month change. This is the "what changed" layer.
// =============================================================================
import refresh from "./generated/refresh.json";
import history from "./generated/history.json";
import type { SparkPoint } from "./types";

export interface HistoryPoint {
  period: string; // e.g. "April 2026"
  month: string | null; // "APR"
  fy: number;
  cbpNationwideYtd: number; // cumulative nationwide encounters YTD at that release
  backfilled?: boolean;
}

const series = ((history as { cbpNationwideYtd?: HistoryPoint[] }).cbpNationwideYtd ?? []) as HistoryPoint[];

export const HISTORY_UPDATED = (history as { lastUpdated?: string }).lastUpdated ?? null;

/** Cumulative nationwide YTD by reporting month, oldest → newest. */
export function cbpYtdSeries(): HistoryPoint[] {
  return series;
}

// CBP resets its cumulative count every October, not every January.
const months = ["October", "November", "December", "January", "February", "March",
  "April", "May", "June", "July", "August", "September"];

function indexOfMonth(p: HistoryPoint): number {
  const index = months.findIndex((name) => name.slice(0, 3).toUpperCase() === p.month);
  if (index < 0 || !Number.isSafeInteger(p.fy) || !Number.isSafeInteger(p.cbpNationwideYtd)
      || p.cbpNationwideYtd < 0) return -1;
  return p.period === `${months[index]} ${p.fy - (index < 3 ? 1 : 0)}` ? index : -1;
}

function increment(rows: HistoryPoint[], i: number): number | null {
  const p = rows[i];
  if (!p) return null;
  const month = indexOfMonth(p);
  if (month < 0) return null;
  const prev = rows[i - 1];
  if (month === 0) return !prev || prev.fy < p.fy ? p.cbpNationwideYtd : null;
  if (!prev || prev.fy !== p.fy || indexOfMonth(prev) !== month - 1) return null;
  const delta = p.cbpNationwideYtd - prev.cbpNationwideYtd;
  return delta >= 0 ? delta : null;
}

/** Only connect consecutive releases in the latest fiscal year. */
export function cbpYtdSpark(rows = series): SparkPoint[] {
  let first = rows.length - 1;
  if (first < 0 || indexOfMonth(rows[first]) < 0) return [];
  while (first > 0 && rows[first].fy === rows[first - 1].fy && increment(rows, first) !== null) first--;
  return rows.slice(first).map((p) => ({
    label: p.month ?? p.period,
    value: p.cbpNationwideYtd,
    partial: p === rows[rows.length - 1] && p.month !== "SEP",
  }));
}

/** Never convert a release gap or a negative revision into a month of encounters. */
export function cbpMonthlyInflows(rows = series) {
  return rows.flatMap(({ period, month, fy }, i) => {
    const inflow = increment(rows, i);
    return inflow === null ? [] : [{ period, month, inflow, fy }];
  });
}

interface CbpRelease {
  ok?: boolean;
  stale?: boolean;
  currentFy?: number | null;
  currentFyYtd?: number | null;
  reportingMonthLabel?: string | null;
  monthlyTotals?: Record<string, number> | null;
}

export interface CbpChange {
  latestPeriod: string;
  fiscalYear: number;
  complete: boolean;
  cumulative: number;
  latestInflow: number | null;
  prevInflow: number | null;
  inflowDeltaPct: number | null;
  points: number;
}

/** A dated total can remain visible when a comparison cannot be verified. */
export function cbpLatestChange(rows = series, release: CbpRelease = refresh.cbp): CbpChange | null {
  const i = rows.length - 1;
  const latest = rows[i];
  if (!latest || indexOfMonth(latest) < 0) return null;
  const prev = rows[i - 1];
  const latestInflow = increment(rows, i);
  const prior = increment(rows, i - 1);
  // Successive YTD releases can revise earlier months. Only compare if the
  // monthly rows of one fresh nationwide CSV corroborate both increments.
  const verified = release.ok && !release.stale && release.currentFy === latest.fy
    && release.reportingMonthLabel === latest.period && release.currentFyYtd === latest.cbpNationwideYtd
    && prev?.fy === latest.fy && latest.month && prev.month && prior !== null && prior > 0
    && latestInflow !== null && release.monthlyTotals?.[latest.month] === latestInflow
    && release.monthlyTotals?.[prev.month] === prior;
  return {
    latestPeriod: latest.period,
    fiscalYear: latest.fy,
    complete: latest.month === "SEP",
    cumulative: latest.cbpNationwideYtd,
    latestInflow,
    prevInflow: verified ? prior : null,
    inflowDeltaPct: verified ? ((latestInflow - prior) / prior) * 100 : null,
    points: rows.length,
  };
}

/** September is a closed fiscal year, not an October comparator. */
export function cbpClosedYears(rows = series) {
  return rows.filter((p) => indexOfMonth(p) === 11);
}

export function cbpLastComplete(rows = series) {
  return cbpClosedYears(rows).pop();
}
