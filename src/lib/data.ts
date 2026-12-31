// Read-only selectors over the sample dataset. Every page in the app pulls
// derived numbers from here so company/state/country pages stay consistent with
// the homepage counters. When USE_DATABASE is wired up these functions are the
// single place to swap in Prisma queries.

import {
  companies,
  companyBySlug,
  states,
  countries,
  iceRows,
  iceByFy,
  iceByState,
  iceByCountry,
  cbpRows,
  cbpMonthly,
  cbpByCountry,
  visaRows,
  visaByCountry,
  wageRows,
  wageByState,
  stateWeight,
  countrySeedBySlug,
  CURRENT_FY,
  FISCAL_YEARS,
  LATEST_COMPLETE_FY,
  EMPLOYER_LATEST_FY,
  FY2026_ELAPSED,
  H1B_NATIONAL,
  DETENTION_NOW,
  pointInTimeAge,
  UPDATED,
} from "./dataset";
import type {
  Metric,
  MetricPeriod,
  SparkPoint,
  Completeness,
  Provenance,
  TrendDirection,
  StatusLevel,
  Company,
  SourceRef,
} from "./types";
import { cbpLatestChange, cbpLastComplete, cbpClosedYears, HISTORY_UPDATED } from "./history";
import refresh from "./generated/refresh.json";
import { EMPLOYERS, EMPLOYERS_META, displayEmployer } from "./employers";
import { formatNumber } from "./format";
import {
  WARN_SUMMARY,
  WARN_SOURCE,
  WARN_COVERAGE_SENTENCE,
  warnEmployeesInYear,
  warnNoticesInYear,
  warnStateSummary,
  warnYearsForState,
} from "./warn-summary";

// When the refresh pipeline last ran (this build). NOT a real-time claim.
export const LAST_REFRESHED: string = refresh.generatedAt;
// Genuinely fetched near-live datapoint (BLS national unemployment rate).
export const LIVE_BLS = refresh.bls as {
  ok: boolean;
  value: number | null;
  period: string | null;
  sourceUpdatedAt?: string;
  fetchedAt: string | null;
  sourceName: string;
  sourceUrl: string;
};
export const REFRESH_MANIFEST = refresh.manifest as {
  key: string;
  mode: string;
  feed: string;
  lastFetchedAt: string | null;
  status: string;
}[];

// Pull only provenance fields off a record (avoids leaking fiscalYear etc).
const srcRef = (r: SourceRef) => ({
  sourceName: r.sourceName,
  sourceUrl: r.sourceUrl,
  sourceUpdatedAt: r.sourceUpdatedAt,
});

// Employer / state / company aggregations use the latest *available* employer
// fiscal year (USCIS Data Hub lags to FY2024). Keep the historical export name.
export const LAST_COMPLETE_FY = EMPLOYER_LATEST_FY;

// Re-export time-frame constants so pages can import them from the data layer.
export {
  CURRENT_FY,
  FISCAL_YEARS,
  FY_COMPLETENESS,
  LATEST_COMPLETE_FY,
  EMPLOYER_LATEST_FY,
} from "./dataset";

function fyTag(y: number): string {
  return `FY${y}`;
}

function pct(a: number, b: number): number {
  if (!b) return 0;
  return ((a - b) / b) * 100;
}
function dir(p: number): Metric["trend"] {
  if (p > 1.5) return "UP";
  if (p < -1.5) return "DOWN";
  return "FLAT";
}

// ---------------------------------------------------------------------------
// Company aggregates
// ---------------------------------------------------------------------------
export function companyTotals(company: Company, fy: number) {
  const y = company.years.find((yr) => yr.fiscalYear === fy);
  if (!y) return null;
  const approvals = y.initialApprovals + y.continuingApprovals;
  const denials = y.initialDenials + y.continuingDenials;
  const approvalRate = approvals + denials > 0 ? approvals / (approvals + denials) : 0;
  return {
    ...y,
    approvals,
    denials,
    approvalRate,
  };
}

export function topSponsors(fy: number = LAST_COMPLETE_FY) {
  return companies
    .map((c) => {
      const t = companyTotals(c, fy)!;
      return {
        slug: c.slug,
        name: c.name,
        stateCode: c.stateCode,
        industry: c.industry,
        approvals: t.approvals,
        denials: t.denials,
        approvalRate: t.approvalRate,
        avgWage: t.avgOfferedWage,
        lcaFilings: t.lcaFilings,
      };
    })
    .sort((a, b) => b.approvals - a.approvals);
}

export function companyTrend(company: Company) {
  return company.years.map((y) => ({
    fiscalYear: y.fiscalYear,
    approvals: y.initialApprovals + y.continuingApprovals,
    denials: y.initialDenials + y.continuingDenials,
    avgWage: y.avgOfferedWage,
  }));
}

// ---------------------------------------------------------------------------
// State aggregates
// ---------------------------------------------------------------------------
export function stateBySlug(code: string) {
  return states.find((s) => s.code.toLowerCase() === code.toLowerCase());
}

export function stateAggregate(code: string) {
  const state = stateBySlug(code);
  if (!state) return null;
  const fy = LAST_COMPLETE_FY;

  // Companies headquartered or with major worksites in the state.
  const stateCompanies = companies
    .filter(
      (c) =>
        c.stateCode === state.code ||
        c.topWorksites.some((w) => w.stateCode === state.code)
    )
    .map((c) => {
      const t = companyTotals(c, fy)!;
      const worksiteShare =
        c.stateCode === state.code
          ? 1
          : c.topWorksites
              .filter((w) => w.stateCode === state.code)
              .reduce((s, w) => s + w.share, 0);
      return {
        slug: c.slug,
        name: c.name,
        approvals: Math.round(t.approvals * worksiteShare),
        avgWage: t.avgOfferedWage,
      };
    })
    .sort((a, b) => b.approvals - a.approvals);

  const totalApprovals = stateCompanies.reduce((s, c) => s + c.approvals, 0);
  const avgWage =
    stateCompanies.length > 0
      ? Math.round(
          stateCompanies.reduce((s, c) => s + c.avgWage, 0) / stateCompanies.length
        )
      : 0;

  // Real WARN totals for this state, or null when the state has no covered feed.
  // `null` and `0` mean different things here and the UI must distinguish them:
  // null = we have no data for this state; 0 = the state is covered and filed none.
  const warnState = warnStateSummary(state.code);
  const warnYears = warnYearsForState(state.code);

  const ice = iceByState.find((r) => r.stateCode === state.code);
  const wage = wageByState.find((w) => w.stateCode === state.code);

  // Top occupations in the state by aggregating tracked-employer job titles.
  const occMap = new Map<string, number>();
  for (const c of companies) {
    if (c.stateCode !== state.code && !c.topWorksites.some((w) => w.stateCode === state.code))
      continue;
    for (const t of c.topJobTitles) {
      occMap.set(t.title, (occMap.get(t.title) ?? 0) + t.share);
    }
  }
  const topOccupations = [...occMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([title]) => title);

  return {
    state,
    fiscalYear: fy,
    totalApprovals,
    avgWage,
    swWageMean: wage?.meanWage ?? null,
    companies: stateCompanies,
    warnState,
    warnYears,
    ice,
    topOccupations,
    h1bWeight: stateWeight[state.code] ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Country aggregates
// ---------------------------------------------------------------------------
export function countryAggregate(slug: string) {
  const country = countries.find((c) => c.slug === slug);
  if (!country) return null;
  const seed = countrySeedBySlug[slug];

  const visas = visaByCountry.filter((v) => v.country === country.name);
  const h1b = visas.find((v) => v.visaClass === "H-1B");
  const f1 = visas.find((v) => v.visaClass === "F-1");

  // Multi-year series: H-1B is the country's real FY2024 approvals scaled by the
  // national H-1B trend; F-1 apportions the national issuance by the country's
  // estimated share (clearly an estimate — see /methodology).
  const f1ShareSum = countries.reduce(
    (s, c) => s + (countrySeedBySlug[c.slug]?.f1Share ?? 0),
    0
  );
  const h1bAnchor = H1B_NATIONAL[LAST_COMPLETE_FY].approvals;
  const series = FISCAL_YEARS.map((fy) => {
    const h1bNational = H1B_NATIONAL[fy]?.approvals ?? h1bAnchor;
    const f1National = visaRows.find((v) => v.visaClass === "F-1" && v.fiscalYear === fy)?.issued ?? 0;
    return {
      fiscalYear: fy,
      h1b: Math.round(seed.h1bApprovals2024 * (h1bNational / h1bAnchor)),
      f1: Math.round((f1National * seed.f1Share) / f1ShareSum),
    };
  });

  const ice = iceByCountry.find((r) => r.country === country.name);
  const cbp = cbpByCountry.find((r) => r.citizenship === country.name);

  return { country, seed, h1b, f1, series, ice, cbp };
}

// ---------------------------------------------------------------------------
// Border / enforcement / visa selectors for section pages
// ---------------------------------------------------------------------------
export function borderYearly(border: "southwest" | "northern" | "nationwide" = "southwest") {
  return cbpRows
    .filter((r) => r.border === border)
    .sort((a, b) => a.fiscalYear - b.fiscalYear);
}
// Keep nationwide fiscal years separate from the curated regional series.
// The archive can advance to a new FY before those other datasets do.
export function nationwideYears() {
  const totals = new Map(borderYearly("nationwide").map((r) => [r.fiscalYear, r.totalEncounters]));
  const closed = cbpLastComplete();
  const latest = cbpLatestChange();
  for (const p of cbpClosedYears()) totals.set(p.fy, p.cbpNationwideYtd);
  if (latest) totals.set(latest.fiscalYear, latest.cumulative);
  return [...totals].sort(([a], [b]) => a - b).map(([fy, value]) => ({
    fy, value, partial: latest?.fiscalYear === fy ? !latest.complete : fy > (closed?.fy ?? LATEST_COMPLETE_FY),
  }));
}
export function borderMonthly() {
  return cbpMonthly;
}
export function borderByCountry() {
  return [...cbpByCountry].sort((a, b) => b.totalEncounters - a.totalEncounters);
}
export function enforcementYearly() {
  return [...iceRows].sort((a, b) => a.fiscalYear - b.fiscalYear);
}
export function enforcementByState() {
  return [...iceByState].sort((a, b) => b.arrests - a.arrests);
}
export function enforcementByCountry() {
  return [...iceByCountry].sort((a, b) => b.removals - a.removals);
}
export function visaSeries(visaClass: string) {
  return visaRows
    .filter((v) => v.visaClass === visaClass)
    .sort((a, b) => a.fiscalYear - b.fiscalYear);
}
export function visaClasses() {
  return [...new Set(visaRows.map((v) => v.visaClass))];
}
export function visaCountryBreakdown(visaClass: string) {
  return visaByCountry
    .filter((v) => v.visaClass === visaClass)
    .sort((a, b) => b.issued - a.issued);
}

// ---------------------------------------------------------------------------
// Workforce selectors
// ---------------------------------------------------------------------------
export function topOccupationsBySponsorship() {
  const map = new Map<string, { share: number; wage: number; n: number }>();
  for (const c of companies) {
    const latest = companyTotals(c, LAST_COMPLETE_FY)!;
    for (const t of c.topJobTitles) {
      const prev = map.get(t.title) ?? { share: 0, wage: 0, n: 0 };
      map.set(t.title, {
        share: prev.share + t.share * latest.approvals,
        wage: prev.wage + t.avgWage,
        n: prev.n + 1,
      });
    }
  }
  return [...map.entries()]
    .map(([title, v]) => ({
      title,
      approxApprovals: Math.round(v.share),
      avgWage: Math.round(v.wage / v.n),
    }))
    .sort((a, b) => b.approxApprovals - a.approxApprovals);
}

// `layoffsVsSponsorship()` was removed on 2026-08-01. It paired modeled per-company
// layoff totals with modeled sponsorship. /layoffs-vs-h1b now uses the real
// WARN × USCIS join, warnH1bCrossLink(), in src/lib/warn.ts.

export function allWageRows() {
  return wageRows;
}
export function wagesByStateRows() {
  return [...wageByState].sort((a, b) => b.meanWage - a.meanWage);
}
// `allLayoffs()` was removed on 2026-08-01. It returned synthesized layoff rows.
// For real notices use recentNotices() / warnForEmployer() in src/lib/warn.ts,
// or the rollups in src/lib/warn-summary.ts.

// ---------------------------------------------------------------------------
// Live counter grid (homepage) — latest-available period per metric
// ---------------------------------------------------------------------------
const SRC = {
  iceStats: { sourceName: "ICE Enforcement and Removal Statistics", sourceUrl: "https://www.ice.gov/statistics", sourceUpdatedAt: UPDATED.ice_stats },
  iceAnnual: { sourceName: "ICE Enforcement and Removal Statistics", sourceUrl: "https://www.ice.gov/statistics", sourceUpdatedAt: UPDATED.ice_annual },
  cbp: { sourceName: "CBP Nationwide Encounters", sourceUrl: "https://www.cbp.gov/newsroom/stats/nationwide-encounters", sourceUpdatedAt: UPDATED.cbp_encounters },
  uscisHub: { sourceName: "USCIS H-1B Employer Data Hub", sourceUrl: "https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub", sourceUpdatedAt: UPDATED.uscis_h1b },
  uscisNational: { sourceName: "USCIS H-1B petition statistics", sourceUrl: "https://www.uscis.gov/tools/reports-and-studies/h-1b-employer-data-hub", sourceUpdatedAt: UPDATED.uscis_h1b_national },
  dos: { sourceName: "Department of State Visa Statistics", sourceUrl: "https://travel.state.gov/content/travel/en/legal/visa-law0/visa-statistics.html", sourceUpdatedAt: UPDATED.dos_visa },
  dol: { sourceName: "DOL OFLC Disclosure Data (LCA / PERM)", sourceUrl: "https://www.dol.gov/agencies/eta/foreign-labor/performance", sourceUpdatedAt: UPDATED.dol_lca },
  warn: WARN_SOURCE,
};

function periodLabel(fy: number | undefined, completeness: Completeness, isLatest: boolean): string {
  if (completeness === "point_in_time") return "Point-in-time";
  if (!fy) return isLatest ? "Latest available" : "—";
  if (completeness === "ytd") return `${fyTag(fy)} YTD`;
  if (completeness === "preliminary") return `${isLatest ? "Latest: " : ""}${fyTag(fy)} preliminary`;
  if (completeness === "estimated") return `${fyTag(fy)} est. pace`;
  return isLatest ? `Latest available: ${fyTag(fy)}` : fyTag(fy);
}

// Default integrity classification from the period's completeness. Finished
// fiscal years and dated snapshots are reported; in-progress / not-yet-released
// figures are projections until the source publishes them.
function defaultProvenance(c: Completeness): Provenance {
  if (c === "complete" || c === "point_in_time") return "reported";
  if (c === "estimated") return "estimated";
  return "projected"; // ytd, preliminary
}

function mp(
  value: number,
  fy: number | undefined,
  completeness: Completeness,
  sourceUpdatedAt: string,
  isLatest: boolean,
  opts: { display?: string; labelOverride?: string; provenance?: Provenance } = {}
): MetricPeriod {
  return {
    value,
    display: opts.display,
    fiscalYear: fy,
    completeness,
    provenance: opts.provenance ?? defaultProvenance(completeness),
    sourceUpdatedAt,
    periodLabel: opts.labelOverride ?? periodLabel(fy, completeness, isLatest),
  };
}

function spk(get: (fy: number) => number, years: number[], partial: number[]): SparkPoint[] {
  return years.map((fy) => ({
    label: `FY${String(fy).slice(2)}`,
    value: get(fy),
    partial: partial.includes(fy),
  }));
}

// Projected full-year pace for a YTD value vs the last complete year.
function ytdTrend(ytd: number, lastComplete: number): { trend: TrendDirection; trendPct: number } {
  const projected = Math.round(ytd / FY2026_ELAPSED);
  const p = pct(projected, lastComplete);
  return { trend: dir(p), trendPct: p };
}

// Employees covered by REAL state-filed WARN notices dated to a calendar year.
// Partial-coverage figure — see WARN_COVERAGE_SENTENCE, surfaced in the tooltip.
function layoffsInYear(y: number): number {
  return warnEmployeesInYear(y);
}

interface BuildArgs {
  key: string;
  label: string;
  unit?: string;
  group: Metric["group"];
  href?: string;
  status: StatusLevel;
  tooltip: string;
  latest: MetricPeriod;
  lastComplete?: MetricPeriod;
  src: SourceRef;
  spark?: SparkPoint[];
  trend?: TrendDirection;
  trendPct?: number;
  paceEstimated?: boolean;
}
function buildMetric(a: BuildArgs): Metric {
  return {
    key: a.key,
    label: a.label,
    value: a.latest.value,
    display: a.latest.display,
    unit: a.unit,
    fiscalYear: a.latest.fiscalYear,
    paceEstimated: a.paceEstimated ?? false,
    trend: a.trend ?? "FLAT",
    trendPct: a.trendPct,
    status: a.status,
    tooltip: a.tooltip,
    href: a.href,
    group: a.group,
    completeness: a.latest.completeness,
    provenance: a.latest.provenance,
    periodLabel: a.latest.periodLabel,
    lastComplete: a.lastComplete,
    spark: a.spark,
    sourceName: a.src.sourceName,
    sourceUrl: a.src.sourceUrl,
    sourceUpdatedAt: a.latest.sourceUpdatedAt,
  };
}

export function buildMetrics(): Metric[] {
  const MACRO_YEARS = FISCAL_YEARS; // 2021..2026
  const H1B_YEARS = [2021, 2022, 2023, 2024, 2025];
  const EMP_YEARS = [2021, 2022, 2023, 2024];

  // Publication dates of the last fully-REPORTED year (FY2024) per source.
  const ICE_FY24_PUB = "2024-12-19";

  // ---- Enforcement ---- (compare projected current year vs last reported FY2024)
  const iceReported = iceByFy[EMPLOYER_LATEST_FY];
  const arrestsTrend = ytdTrend(iceByFy[CURRENT_FY].arrests, iceReported.arrests);
  const removalsTrend = ytdTrend(iceByFy[CURRENT_FY].removals, iceReported.removals);
  const detentionPct = pct(DETENTION_NOW.value, iceReported.detentionAvgDaily);
  const detentionAge = pointInTimeAge(DETENTION_NOW.asOf, DETENTION_NOW.staleAfterDays);

  // ---- Border ----
  const border = cbpLatestChange();
  const closed = cbpLastComplete();
  const cbpDate = HISTORY_UPDATED?.slice(0, 10) ?? UPDATED.cbp_encounters;
  const historic = cbpRows.find((r) => r.fiscalYear === LATEST_COMPLETE_FY && r.border === "nationwide")!;
  const complete = mp(closed?.cbpNationwideYtd ?? historic.totalEncounters,
    closed?.fy ?? historic.fiscalYear, "complete", closed ? cbpDate : historic.sourceUpdatedAt, false);
  const borderSpark = nationwideYears().filter((r) => !r.partial)
    .map((r) => ({ label: fyTag(r.fy), value: r.value }));

  // ---- H-1B national ----
  const h1bLatest = H1B_NATIONAL[LATEST_COMPLETE_FY]; // FY2025 (not yet released → projected)
  const h1bComplete = H1B_NATIONAL[EMPLOYER_LATEST_FY]; // FY2024 final (reported)
  const h1bApprPct = pct(h1bLatest.approvals, h1bComplete.approvals);
  const h1bDenPct = pct(h1bLatest.denials, h1bComplete.denials);

  // ---- Visas ----
  const f1Now = visaRows.find((v) => v.visaClass === "F-1" && v.fiscalYear === CURRENT_FY)!;
  const f1Reported = visaRows.find((v) => v.visaClass === "F-1" && v.fiscalYear === EMPLOYER_LATEST_FY)!;
  const f1Trend = ytdTrend(f1Now.issued, f1Reported.issued);

  // ---- Workforce ----
  // Real Data Hub #1, not the curated profile set — those disagreed on both the
  // employer name and the fiscal year before the 2026-08 correction.
  const topDirectoryEmployer = EMPLOYERS[0];
  function weightedWage(fy: number): number {
    const s = topSponsors(fy);
    const tot = s.reduce((a, c) => a + c.approvals, 0);
    return tot ? Math.round(s.reduce((a, c) => a + c.avgWage * c.approvals, 0) / tot) : 0;
  }
  const avgWage = weightedWage(EMPLOYER_LATEST_FY);

  const layoffsLatest = layoffsInYear(CURRENT_FY);
  const layoffsComplete = layoffsInYear(LATEST_COMPLETE_FY);

  // Top state by real Data Hub approvals (each employer's primary worksite
  // state), replacing the hand-assigned stateWeight ranking.
  const stateApprovals = new Map<string, number>();
  for (const e of EMPLOYERS) {
    if (!e.topState) continue;
    stateApprovals.set(e.topState, (stateApprovals.get(e.topState) ?? 0) + e.approvals);
  }
  const topDirectoryState = [...stateApprovals.entries()]
    .map(([code, approvals]) => ({ code, approvals }))
    .sort((a, b) => b.approvals - a.approvals)[0] ?? { code: "—", approvals: 0 };

  const topNationality = visaByCountry
    .filter((v) => v.visaClass === "H-1B")
    .sort((a, b) => b.issued - a.issued)[0];

  const metrics: Metric[] = [
    buildMetric({
      key: "ice_arrests_fy",
      label: "ICE arrests",
      unit: "people",
      group: "enforcement",
      href: "/immigration/enforcement-trends",
      status: "RED",
      tooltip:
        "Administrative arrests by ICE. FY2026 is year-to-date; the trend projects a full-year pace from the elapsed share of the fiscal year. An arrest is not a deportation (see methodology).",
      latest: mp(iceByFy[CURRENT_FY].arrests, CURRENT_FY, "ytd", UPDATED.ice_stats, true),
      lastComplete: mp(iceReported.arrests, EMPLOYER_LATEST_FY, "complete", ICE_FY24_PUB, false),
      src: SRC.iceStats,
      spark: spk((fy) => iceByFy[fy]?.arrests ?? 0, MACRO_YEARS, [CURRENT_FY, LATEST_COMPLETE_FY]),
      trend: arrestsTrend.trend,
      trendPct: arrestsTrend.trendPct,
      paceEstimated: true,
    }),
    buildMetric({
      key: "removals_fy",
      label: "Deportations / removals",
      unit: "people",
      group: "enforcement",
      href: "/immigration/enforcement-trends",
      status: "RED",
      tooltip:
        "Noncitizens removed under an order of removal. FY2026 is year-to-date with a projected full-year pace. Removals differ from arrests and from detention counts.",
      latest: mp(iceByFy[CURRENT_FY].removals, CURRENT_FY, "ytd", UPDATED.ice_stats, true),
      lastComplete: mp(iceReported.removals, EMPLOYER_LATEST_FY, "complete", ICE_FY24_PUB, false),
      src: SRC.iceStats,
      spark: spk((fy) => iceByFy[fy]?.removals ?? 0, MACRO_YEARS, [CURRENT_FY, LATEST_COMPLETE_FY]),
      trend: removalsTrend.trend,
      trendPct: removalsTrend.trendPct,
      paceEstimated: true,
    }),
    buildMetric({
      key: "detention_population",
      label: "ICE detention population",
      unit: "people",
      group: "enforcement",
      href: "/immigration/enforcement-trends",
      status: "RED",
      tooltip:
        `People in ICE detention on ${DETENTION_NOW.asOf}. This is a point-in-time snapshot of one day, not a fiscal-year total. ` +
        (detentionAge.stale
          ? `This snapshot is ${detentionAge.days} days old and ICE has almost certainly published newer figures since; treat it as dated. `
          : "") +
        "Detention counts cannot be added to arrests or removals because they measure different things.",
      latest: mp(DETENTION_NOW.value, undefined, "point_in_time", DETENTION_NOW.asOf, true, {
        labelOverride: detentionAge.stale
          ? `Snapshot · ${DETENTION_NOW.asOf} (${detentionAge.days} days old)`
          : undefined,
      }),
      lastComplete: mp(iceReported.detentionAvgDaily, EMPLOYER_LATEST_FY, "complete", ICE_FY24_PUB, false, { labelOverride: `${fyTag(EMPLOYER_LATEST_FY)} avg daily` }),
      src: { ...SRC.iceStats, sourceUpdatedAt: DETENTION_NOW.asOf },
      spark: spk((fy) => iceByFy[fy]?.detentionAvgDaily ?? 0, MACRO_YEARS, [CURRENT_FY, LATEST_COMPLETE_FY]),
      trend: dir(detentionPct),
      trendPct: detentionPct,
    }),
    buildMetric({
      key: "border_encounters_fy",
      label: "Border encounters",
      unit: "encounters",
      group: "border",
      href: "/border/encounters",
      status: "GREEN",
      tooltip: "Nationwide CBP encounters count events, not unique people or deportations. Fiscal years start in October. The trend view shows completed years only.",
      latest: border
        ? mp(border.cumulative, border.fiscalYear, border.complete ? "complete" : "ytd", cbpDate, true, {
            provenance: "reported",
            labelOverride: `FY${border.fiscalYear} through ${border.latestPeriod}`,
          })
        : complete,
      lastComplete: complete,
      src: SRC.cbp,
      spark: borderSpark.slice(-5),
    }),
    buildMetric({
      key: "h1b_approvals_fy",
      label: "H-1B approvals",
      unit: "petitions",
      group: "visa",
      href: "/h1b/top-sponsors",
      status: "GREEN",
      tooltip:
        "USCIS H-1B petition approvals (initial + continuing) nationwide. FY2025 figures are preliminary; FY2024 (399,395) is final. USCIS approvals are not State Department visa issuances.",
      latest: mp(h1bLatest.approvals, LATEST_COMPLETE_FY, "preliminary", UPDATED.uscis_h1b_national, true),
      lastComplete: mp(h1bComplete.approvals, EMPLOYER_LATEST_FY, "complete", UPDATED.uscis_h1b, false),
      src: SRC.uscisNational,
      spark: spk((fy) => H1B_NATIONAL[fy]?.approvals ?? 0, H1B_YEARS, [LATEST_COMPLETE_FY]),
      trend: dir(h1bApprPct),
      trendPct: h1bApprPct,
    }),
    buildMetric({
      key: "h1b_denials_fy",
      label: "H-1B denials",
      unit: "petitions",
      group: "visa",
      href: "/h1b/top-sponsors",
      status: "AMBER",
      tooltip:
        "USCIS H-1B petition denials nationwide. FY2025 is preliminary. Denial rates vary year to year with policy and case mix.",
      latest: mp(h1bLatest.denials, LATEST_COMPLETE_FY, "preliminary", UPDATED.uscis_h1b_national, true),
      lastComplete: mp(h1bComplete.denials, EMPLOYER_LATEST_FY, "complete", UPDATED.uscis_h1b, false),
      src: SRC.uscisNational,
      spark: spk((fy) => H1B_NATIONAL[fy]?.denials ?? 0, H1B_YEARS, [LATEST_COMPLETE_FY]),
      trend: dir(h1bDenPct),
      trendPct: h1bDenPct,
    }),
    buildMetric({
      key: "f1_visas_year",
      label: "F-1 student visas",
      unit: "visas",
      group: "visa",
      href: "/visa/f1-student-visas",
      status: "AMBER",
      tooltip:
        "F-1 academic student visas issued by U.S. consulates (Department of State). FY2026 is year-to-date with a projected full-year pace.",
      latest: mp(f1Now.issued, CURRENT_FY, "ytd", UPDATED.dos_visa, true),
      lastComplete: mp(f1Reported.issued, EMPLOYER_LATEST_FY, "complete", UPDATED.dos_visa, false),
      src: SRC.dos,
      spark: spk((fy) => visaRows.find((v) => v.visaClass === "F-1" && v.fiscalYear === fy)?.issued ?? 0, MACRO_YEARS, [CURRENT_FY, LATEST_COMPLETE_FY]),
      trend: f1Trend.trend,
      trendPct: f1Trend.trendPct,
      paceEstimated: true,
    }),
    buildMetric({
      key: "top_h1b_employer",
      label: "Top H-1B sponsoring employer",
      unit: "approvals",
      group: "workforce",
      href: `/employer/${topDirectoryEmployer.slug}`,
      status: "GREEN",
      tooltip:
        `Employer with the most H-1B approvals in the latest published USCIS Employer Data Hub export (FY${EMPLOYERS_META.fiscalYear}), ` +
        "read directly from that file. Sponsorship volume does not by itself indicate displacement of U.S. workers.",
      latest: mp(
        topDirectoryEmployer.approvals,
        EMPLOYERS_META.fiscalYear,
        "complete",
        UPDATED.uscis_h1b,
        true,
        { display: displayEmployer(topDirectoryEmployer.name) }
      ),
      src: SRC.uscisHub,
    }),
    buildMetric({
      key: "avg_h1b_wage",
      label: "Average H-1B offered wage",
      unit: "USD",
      group: "workforce",
      href: "/layoffs-vs-h1b",
      status: "GREEN",
      tooltip:
        "Modeled, not reported: an approval-weighted average of approximate FY2024 offered wages entered by hand for a curated set of large H-1B employers. It is not computed from the DOL OFLC disclosure files and is not a published national average wage.",
      latest: mp(avgWage, EMPLOYER_LATEST_FY, "complete", UPDATED.dol_lca, true, {
        provenance: "modeled",
      }),
      src: SRC.dol,
      spark: spk(weightedWage, EMP_YEARS, []),
      trend: "UP",
    }),
    buildMetric({
      key: "layoffs_year",
      label: "Layoffs noticed (WARN)",
      unit: "employees",
      group: "workforce",
      href: "/layoffs",
      status: "AMBER",
      tooltip:
        `Employees covered by real WARN Act layoff notices dated to ${CURRENT_FY}. ` +
        `${WARN_SUMMARY.yearBasisNote} ${WARN_COVERAGE_SENTENCE} ` +
        "Every notice links back to the state portal it came from. " +
        "Layoffs do not prove replacement by foreign workers (see methodology).",
      latest: mp(layoffsLatest, CURRENT_FY, "ytd", WARN_SOURCE.sourceUpdatedAt, true, {
        labelOverride: `${CURRENT_FY} · ${WARN_SUMMARY.stateCount} states`,
        provenance: "reported",
      }),
      lastComplete: mp(layoffsComplete, LATEST_COMPLETE_FY, "complete", WARN_SOURCE.sourceUpdatedAt, false, {
        labelOverride: `${LATEST_COMPLETE_FY} · ${WARN_SUMMARY.stateCount} states`,
        provenance: "reported",
      }),
      src: SRC.warn,
      spark: spk(layoffsInYear, [2022, 2023, 2024, 2025, 2026], [CURRENT_FY]),
    }),
    buildMetric({
      key: "top_h1b_state",
      label: "Top state for H-1B sponsorship",
      group: "workforce",
      href: `/h1b/state/${topDirectoryState.code}`,
      status: "GREEN",
      tooltip:
        `State with the most H-1B approvals in the FY${EMPLOYERS_META.fiscalYear} USCIS Employer Data Hub, counted from each employer's primary worksite state in that file.`,
      latest: mp(topDirectoryState.approvals, EMPLOYERS_META.fiscalYear, "complete", UPDATED.uscis_h1b, true, {
        display: topDirectoryState.code,
      }),
      src: SRC.uscisHub,
    }),
    buildMetric({
      key: "top_nationality",
      label: "Top nationality: H-1B approvals",
      unit: "approvals",
      group: "visa",
      href: `/country/${countries.find((c) => c.name === topNationality.country)?.slug ?? "india"}`,
      status: "GREEN",
      tooltip:
        "Country of birth with the most H-1B approvals in the latest available USCIS data (FY2024): India, 283,397 of 399,395 (about 71%).",
      latest: mp(topNationality.issued, EMPLOYER_LATEST_FY, "complete", UPDATED.uscis_h1b, true, { display: topNationality.country ?? "—" }),
      src: SRC.uscisHub,
    }),
  ];

  // Genuinely near-live, fetched-at-build datapoint (real, no projection):
  // BLS national unemployment rate. Workforce context, updated monthly by BLS.
  if (LIVE_BLS.value != null) {
    metrics.push(
      buildMetric({
        key: "bls_unemployment",
        label: "U.S. unemployment rate (BLS)",
        group: "workforce",
        status: "GREEN",
        tooltip:
          "National seasonally-adjusted unemployment rate, fetched from the BLS Public Data API when this site was last built. Real and near-live (BLS updates it monthly); shown as workforce context.",
        latest: mp(0, undefined, "point_in_time", LIVE_BLS.sourceUpdatedAt ?? LAST_REFRESHED, true, {
          display: `${LIVE_BLS.value}%`,
          labelOverride: LIVE_BLS.period ?? "Latest release",
          provenance: "reported",
        }),
        src: {
          sourceName: LIVE_BLS.sourceName,
          sourceUrl: LIVE_BLS.sourceUrl,
          sourceUpdatedAt: LIVE_BLS.sourceUpdatedAt ?? LAST_REFRESHED,
        },
      })
    );
  }

  return metrics;
}

// ---------------------------------------------------------------------------
// Search (employers, states, countries, visa types, job titles)
// ---------------------------------------------------------------------------
export interface SearchResult {
  /**
   * `company` is one of the ten curated employer profiles; `employer` is a row
   * from the USCIS H-1B Employer Data Hub directory. They are different pages
   * about different things (/company/amazon is a written profile,
   * /employer/amazon-com-services-llc is a sponsorship record), so they stay
   * separate types rather than being merged into one list.
   */
  type: "company" | "employer" | "state" | "country" | "visa" | "occupation";
  label: string;
  sublabel: string;
  href: string;
}

/**
 * Punctuation-blind form of a string, for matching only.
 *
 * The site's own vocabulary is hyphenated ("H-1B", "F-1", "WAL MART ASSOCIATES
 * INC") while readers type it plain — and the site's own URLs are plain
 * (/h1b/top-sponsors, /h1b/salaries/...). Before this, "h1b" matched nothing
 * anywhere: not the search box, not the employer directory, not the change
 * archive, even though "H-1B" matched all three. Stripping non-alphanumerics on
 * both sides makes the two spellings the same query.
 */
export function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * How well a candidate answers the query, or -1 for no match.
 *
 * Corpus order is not relevance. Typing "CA" used to return HCL America first,
 * because "hcl ameri(ca)" happens to contain the letters and companies are
 * scanned before states — so Enter, which follows the first result, navigated
 * to an employer profile instead of California. Scoring by WHERE the match
 * falls fixes that without reordering the corpora: an exact hit beats a
 * start-of-string hit, which beats a word-start hit, which beats an accident
 * in the middle of a word.
 */
function matchScore(candidate: string, q: string, sq: string): number {
  const lower = candidate.toLowerCase();
  const squashed = squash(candidate);
  if (lower === q || squashed === sq) return 100;
  if (squashed.startsWith(sq)) return 80;
  // Start of any later word — "services" in "AMAZON.COM SERVICES LLC".
  if (lower.split(/[^a-z0-9]+/).some((w) => w.startsWith(q))) return 60;
  if (squashed.includes(sq)) return 40;
  return -1;
}

/**
 * Visa classes that have a page to send a reader to.
 *
 * The dataset also carries J-1, EB and Family-based IV, but no page on the site
 * discusses them — the old code sent every unmatched class to /h1b/top-sponsors,
 * so searching "J-1" offered an H-1B page that never mentions J-1. A search
 * result is a promise about the destination; classes without one are omitted
 * rather than pointed somewhere plausible.
 */
const VISA_PAGES: Record<string, string> = {
  "F-1": "/visa/f1-student-visas",
  "H-1B": "/h1b/top-sponsors",
};

export interface SearchOptions {
  /** Max results per type, so one big corpus cannot crowd out the others. */
  perType?: number;
  /** Max results overall. */
  limit?: number;
}

/**
 * Site-wide lookup across every entity that has its own page.
 *
 * The employer directory is included here rather than bolted onto one surface.
 * It is the largest corpus the site has (2,600+ real sponsors) and it was
 * previously reachable only from /search and /h1b/employers — so the search box
 * on the homepage, which invites "Search employer", answered "Nothing matches"
 * for Wipro, Deloitte, Accenture and 2,611 others. The weight is already in the
 * bundle either way: data.ts imports EMPLOYERS for the H-1B selectors above.
 */
/**
 * Every match for a query, ranked, before any cap is applied.
 *
 * Split out so `search` and `searchTotals` share one pass over the corpora
 * instead of scanning 2,600+ employers twice per keystroke.
 */
function rankedMatches(query: string): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const sq = squash(q);
  if (!sq) return [];

  // One or two characters is a state code or a visa class, not a prefix: "CA"
  // otherwise word-start-matches 297 employers (Capgemini, Capital One,
  // Caterpillar…) and buries California in them. Short queries take exact
  // matches only.
  const minScore = sq.length <= 2 ? 100 : 0;

  const scored: { score: number; result: SearchResult }[] = [];
  const add = (score: number, result: SearchResult) => {
    if (score >= minScore && score >= 0) scored.push({ score, result });
  };

  for (const c of companies) {
    // Industry is a weaker signal than the name, so it never scores above a
    // mid-word name hit.
    const score = Math.max(matchScore(c.name, q, sq), Math.min(matchScore(c.industry, q, sq), 30));
    add(score, {
      type: "company",
      label: c.name,
      sublabel: `${c.industry} · ${c.headquartersCity}, ${c.stateCode}`,
      href: `/company/${c.slug}`,
    });
  }
  for (const e of EMPLOYERS) {
    add(matchScore(e.name, q, sq), {
      type: "employer",
      label: displayEmployer(e.name),
      sublabel: `${formatNumber(e.approvals)} H-1B approvals${e.topState ? ` · ${e.topState}` : ""}`,
      href: `/employer/${e.slug}`,
    });
  }
  for (const s of states) {
    // The two-letter code is an exact-or-nothing match: treating it as a
    // substring would make every query containing "ca" a hit for California.
    const score = squash(s.code) === sq ? 100 : matchScore(s.name, q, sq);
    add(score, {
      type: "state",
      label: s.name,
      sublabel: `State · ${s.region}`,
      href: `/state/${s.code}`,
    });
  }
  for (const c of countries) {
    add(matchScore(c.name, q, sq), {
      type: "country",
      label: c.name,
      sublabel: `Country · ${c.region}`,
      href: `/country/${c.slug}`,
    });
  }
  for (const v of visaClasses()) {
    const href = VISA_PAGES[v];
    if (!href) continue;
    add(matchScore(v, q, sq), { type: "visa", label: v, sublabel: "Visa class", href });
  }
  const occSeen = new Set<string>();
  for (const c of companies) {
    for (const t of c.topJobTitles) {
      if (occSeen.has(t.title)) continue;
      const score = matchScore(t.title, q, sq);
      if (score < 0) continue;
      occSeen.add(t.title);
      add(score, {
        type: "occupation",
        label: t.title,
        sublabel: "Job title · H-1B salaries",
        href: `/h1b/salaries/${t.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
      });
    }
  }

  // Equal scores break toward the more specific answer: one California, one
  // India, thousands of employers whose names happen to contain the word. Within
  // a type, ties keep corpus order — EMPLOYERS arrives pre-sorted by approvals,
  // so the bigger sponsor comes first — which a stable sort preserves.
  scored.sort((a, b) => b.score - a.score || TYPE_RANK[b.result.type] - TYPE_RANK[a.result.type]);
  return scored.map((s) => s.result);
}

/** Tie-break order only. Higher wins when two results score the same. */
const TYPE_RANK: Record<SearchResult["type"], number> = {
  state: 6,
  country: 5,
  visa: 4,
  company: 3,
  occupation: 2,
  employer: 1,
};

export function search(query: string, opts: SearchOptions = {}): SearchResult[] {
  const perType = opts.perType ?? 6;
  const limit = opts.limit ?? 12;
  const perTypeCount: Partial<Record<SearchResult["type"], number>> = {};
  const out: SearchResult[] = [];
  for (const result of rankedMatches(query)) {
    const n = perTypeCount[result.type] ?? 0;
    if (n >= perType) continue;
    perTypeCount[result.type] = n + 1;
    out.push(result);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * How many results each type has in total, ignoring the caps.
 *
 * The results page prints "H-1B sponsors · 8" next to a capped list; without
 * this it was printing the size of the truncated list as though it were the
 * whole answer, so 297 matches read as 8.
 */
export function searchTotals(query: string): Partial<Record<SearchResult["type"], number>> {
  const totals: Partial<Record<SearchResult["type"], number>> = {};
  for (const r of rankedMatches(query)) totals[r.type] = (totals[r.type] ?? 0) + 1;
  return totals;
}
