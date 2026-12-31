#!/usr/bin/env node
/**
 * ImmigrationClock — build-time / scheduled data refresh.
 *
 * Runs as `prebuild` and in the scheduled GitHub Action. It fetches from public
 * sources that expose a reliable machine-readable feed, and writes the results
 * (with a real `fetchedAt` timestamp) to src/lib/generated/refresh.json, which
 * the app reads at build time.
 *
 * INTEGRITY RULES (enforced here):
 *  - We only mark a value `reported` when we actually fetched it from the source.
 *  - On any failure we keep the LAST GOOD fetched value (never fabricate a new
 *    one) and flag the source as stale — the build still succeeds.
 *  - `generatedAt` records when the pipeline last ran (this build). It is NOT a
 *    claim that the underlying datasets are real-time.
 *
 * Most federal immigration datasets (CBP, ICE, USCIS, DOS) publish via Excel/PDF
 * behind dynamic pages with no stable API, so their figures are maintained in
 * src/lib/source-data.ts as the latest published values + clearly-labelled
 * projections, then serialized to src/lib/generated/dataset.json by
 * scripts/build-dataset.ts (the prebuild step that runs right after this one).
 * As stable feeds are wired, add them to FEEDS below.
 */
import { writeFile, readFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { latestCbpAorCsv } from "./cbp-links.mjs";
import { fetchEoirCaseload } from "./eoir-caseload.mjs";

const OUT = fileURLToPath(new URL("../src/lib/generated/refresh.json", import.meta.url));
// Machine-readable manifest served as a static asset at /data-manifest.json
const PUBLIC_OUT = fileURLToPath(new URL("../public/data-manifest.json", import.meta.url));
// Growing historical archive (seeded by scripts/backfill-history.mjs).
const HISTORY_OUT = fileURLToPath(new URL("../src/lib/generated/history.json", import.meta.url));
const TIMEOUT_MS = 15000;
const CBP_MONTH_ORDER = { OCT: 1, NOV: 2, DEC: 3, JAN: 4, FEB: 5, MAR: 6, APR: 7, MAY: 8, JUN: 9, JUL: 10, AUG: 11, SEP: 12 };

async function fetchWithTimeout(url, opts = {}, timeout = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal, headers: { "User-Agent": "ImmigrationClock/1.0", ...(opts.headers || {}) } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(t);
  }
}

async function fetchJson(url, opts = {}) {
  return (await fetchWithTimeout(url, opts)).json();
}

/** Minimal RFC-4180-ish CSV line parser (handles quoted fields with commas). */
function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

async function loadPrevious() {
  try {
    return JSON.parse(await readFile(OUT, "utf8"));
  } catch {
    return null;
  }
}

// --- BLS national unemployment rate (real, no API key, monthly) ---------------
async function fetchBlsUnemployment(prev) {
  const url = "https://api.bls.gov/publicAPI/v1/timeseries/data/LNS14000000";
  try {
    const j = await fetchJson(url);
    const series = j?.Results?.series?.[0]?.data;
    if (!Array.isArray(series) || series.length === 0) throw new Error("no data");
    const latest = series[0];
    const value = parseFloat(latest.value);
    if (!Number.isFinite(value)) throw new Error("bad value");
    return {
      ok: true,
      value,
      period: `${latest.periodName} ${latest.year}`,
      sourceUpdatedAt: `${latest.year}-${String(latest.period).replace("M", "").padStart(2, "0")}-01`,
      fetchedAt: new Date().toISOString(),
      sourceName: "U.S. Bureau of Labor Statistics",
      sourceUrl: "https://www.bls.gov/cps/",
      note: "Seasonally adjusted national unemployment rate (LNS14000000).",
    };
  } catch (err) {
    console.warn(`[refresh] BLS unemployment fetch failed: ${err.message}; keeping last good value`);
    const last = prev?.bls;
    return last
      ? { ...last, ok: false, note: `Last good value (fetch failed: ${err.message}).` }
      : { ok: false, value: null, period: null, fetchedAt: null, note: `Unavailable (${err.message}).`, sourceName: "U.S. Bureau of Labor Statistics", sourceUrl: "https://www.bls.gov/cps/" };
  }
}

// --- CBP Nationwide Encounters (real, CSV, monthly) --------------------------
// CBP publishes a CSV per reporting month at a predictable path, linked from the
// landing page. Each row is an encounter count by FY / month / component /
// citizenship; summing per fiscal year gives the nationwide total (full year for
// completed FYs, year-to-date for the in-progress FY, tagged "(FYTD)").
const CBP_HOST = "https://www.cbp.gov";
const CBP_LANDING = "https://www.cbp.gov/document/stats/nationwide-encounters";
const CBP_NEWSROOM = "https://www.cbp.gov/newsroom/stats/nationwide-encounters";
const MONTH_NAMES = {
  JAN: "January", FEB: "February", MAR: "March", APR: "April", MAY: "May", JUN: "June",
  JUL: "July", AUG: "August", SEP: "September", OCT: "October", NOV: "November", DEC: "December",
};

async function fetchCbpEncounters(prev) {
  try {
    const page = await (await fetchWithTimeout(CBP_LANDING)).text();
    // The newest "...-aor.csv" link appears first on the page (see cbp-links.mjs
    // for the "_0" re-upload suffix CBP sometimes adds).
    const latest = latestCbpAorCsv(page);
    if (!latest) throw new Error("no nationwide-encounters CSV link on landing page");
    const csvUrl = CBP_HOST + latest.path;
    const monthAbbr = latest.monthAbbr;

    const csv = await (await fetchWithTimeout(csvUrl, {}, 30000)).text();
    const lines = csv.split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) throw new Error("empty CSV");
    const H = parseCsvLine(lines[0]).map((h) => h.trim());
    const fyI = H.indexOf("Fiscal Year");
    const cntI = H.indexOf("Encounter Count");
    const monthI = H.findIndex((h) => /^month(?: \(abbv\))?$/i.test(h));
    // Extra evidence for the Pulse; never make a missing month column a
    // failure of the existing annual feed.
    const monthly = new Map();
    const invalidMonths = new Set();
    let incompleteRows = false;
    if (fyI < 0 || cntI < 0) throw new Error("unexpected CSV columns");

    const totals = {};
    let currentFy = null;
    for (let i = 1; i < lines.length; i++) {
      const r = parseCsvLine(lines[i]);
      if (r.length < H.length) { incompleteRows = true; continue; }
      const fyRaw = (r[fyI] || "").trim();
      const fy = parseInt(fyRaw, 10);
      if (!Number.isFinite(fy)) { incompleteRows = true; continue; }
      const n = parseInt((r[cntI] || "0").replace(/[^0-9-]/g, ""), 10) || 0;
      totals[fy] = (totals[fy] || 0) + n;
      if (monthI >= 0) {
        const raw = r[monthI].trim().toUpperCase();
        const key = raw.slice(0, 3);
        if (!CBP_MONTH_ORDER[key] || (raw !== key && raw !== MONTH_NAMES[key]?.toUpperCase())
            || !/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(r[cntI].trim()) || !Number.isSafeInteger(n)) {
          invalidMonths.add(fy);
        } else {
          const byMonth = monthly.get(fy) ?? {};
          byMonth[key] = (byMonth[key] ?? 0) + n;
          monthly.set(fy, byMonth);
        }
      }
      if (/FYTD/i.test(fyRaw)) currentFy = fy; // in-progress FY is tagged "(FYTD)"
    }
    // The in-progress year is tagged "(FYTD)". A September release closes the
    // fiscal year, so it may carry no tag at all; then the newest year in the
    // file is the one being reported (complete, through September). Before this,
    // that case threw "no rows parsed" and kept August's figure.
    if (!currentFy && monthAbbr === "SEP") {
      const years = Object.keys(totals).map(Number).filter(Number.isFinite);
      if (years.length) currentFy = Math.max(...years);
    }
    if (!currentFy || Object.keys(totals).length === 0) {
      throw new Error(`no rows parsed (${Object.keys(totals).length} fiscal years, no FYTD tag, file month ${monthAbbr ?? "unknown"})`);
    }

    const fyTotals = {};
    for (const [fy, v] of Object.entries(totals)) if (Number(fy) !== currentFy) fyTotals[fy] = v;
    const currentFyYtd = totals[currentFy];
    const byMonth = monthly.get(currentFy);
    const monthlyTotals = byMonth && !incompleteRows && !invalidMonths.has(currentFy)
      && Object.keys(byMonth).length === CBP_MONTH_ORDER[monthAbbr]
      && Object.keys(byMonth).every((key) => CBP_MONTH_ORDER[key] <= CBP_MONTH_ORDER[monthAbbr])
      && Object.values(byMonth).reduce((sum, n) => sum + n, 0) === currentFyYtd
      ? byMonth : null;
    // Oct–Dec fall in the prior calendar year; everything else matches the FY.
    const calYear = monthAbbr && ["OCT", "NOV", "DEC"].includes(monthAbbr) ? currentFy - 1 : currentFy;
    const reportingMonthLabel = monthAbbr ? `${MONTH_NAMES[monthAbbr]} ${calYear}` : `FY${currentFy} YTD`;

    return {
      ok: true,
      stale: false,
      reportingMonth: monthAbbr,
      reportingMonthLabel,
      currentFy,
      currentFyYtd,
      monthlyTotals,
      fyTotals,
      datasetUrl: csvUrl,
      fetchedAt: new Date().toISOString(),
      sourceName: "CBP Nationwide Encounters",
      sourceUrl: CBP_NEWSROOM,
      sourceUpdatedAt: new Date().toISOString().slice(0, 10),
      note: `Nationwide encounters summed from CBP's published CSV. FY${currentFy} is year-to-date through ${reportingMonthLabel}.`,
    };
  } catch (err) {
    console.warn(`[refresh] CBP encounters fetch failed: ${err.message}; keeping last good value`);
    const last = prev?.cbp;
    return last && last.currentFyYtd != null
      ? { ...last, ok: false, stale: true, note: `Last good value (fetch failed: ${err.message}).` }
      : {
          ok: false, stale: false, currentFy: null, currentFyYtd: null, fyTotals: {}, fetchedAt: null,
          note: `Unavailable (${err.message}).`, sourceName: "CBP Nationwide Encounters", sourceUrl: CBP_NEWSROOM,
        };
  }
}

// --- Texas WARN layoff notices (real, Socrata JSON) --------------------------
// There is no national WARN feed; Texas publishes a clean, current Socrata table
// (Texas Workforce Commission). We ingest Texas as a real, reported series and
// label coverage honestly (TX only) — other states remain curated/modeled. Add
// more states here as they expose machine-readable feeds.
const WARN_TX_BASE = "https://data.texas.gov/resource/8w53-c4f6.json";
const WARN_TX_PAGE = "https://data.texas.gov/d/8w53-c4f6";

async function fetchWarnTexas(prev) {
  try {
    const year = new Date().getFullYear();
    const prevYear = year - 1;
    const q = async (paramsObj) => {
      const usp = new URLSearchParams(paramsObj).toString();
      return (await fetchWithTimeout(`${WARN_TX_BASE}?${usp}`, {}, 20000)).json();
    };
    const num = (x) => {
      const n = parseInt(x, 10);
      return Number.isFinite(n) ? n : 0;
    };

    const ytdRes = await q({
      $select: "sum(total_layoff_number) as n,count(1) as c",
      $where: `notice_date>='${year}-01-01'`,
    });
    const prevRes = await q({
      $select: "sum(total_layoff_number) as n,count(1) as c",
      $where: `notice_date between '${prevYear}-01-01' and '${prevYear}-12-31'`,
    });
    const recentRaw = await q({
      $select: "notice_date,job_site_name,city_name,total_layoff_number",
      $order: "notice_date desc",
      $limit: "6",
    });
    const monthlyRaw = await q({
      $select: "date_trunc_ym(notice_date) as m, sum(total_layoff_number) as n, count(1) as c",
      $group: "m",
      $order: "m desc",
      $limit: "15",
    });

    const ytdTotal = num(ytdRes?.[0]?.n);
    const ytdCount = num(ytdRes?.[0]?.c);
    const prevTotal = num(prevRes?.[0]?.n);
    const prevCount = num(prevRes?.[0]?.c);
    if (!ytdCount && !prevCount) throw new Error("no rows returned");

    const recent = (recentRaw || []).map((r) => ({
      noticeDate: (r.notice_date || "").slice(0, 10),
      employer: r.job_site_name || "—",
      city: r.city_name || "",
      employees: num(r.total_layoff_number),
    }));
    // Chronological monthly series (oldest → newest), "YYYY-MM" keys.
    const monthly = (monthlyRaw || [])
      .map((r) => ({ month: (r.m || "").slice(0, 7), total: num(r.n), count: num(r.c) }))
      .filter((r) => r.month)
      .reverse();

    return {
      ok: true,
      stale: false,
      state: "TX",
      ytdYear: year,
      ytdTotal,
      ytdCount,
      prevYear,
      prevTotal,
      prevCount,
      recent,
      monthly,
      fetchedAt: new Date().toISOString(),
      sourceName: "Texas WARN Notices (Texas Workforce Commission)",
      sourceUrl: WARN_TX_PAGE,
      datasetUrl: WARN_TX_BASE,
      sourceUpdatedAt: new Date().toISOString().slice(0, 10),
      note: `Texas WARN layoff notices via data.texas.gov. ${year} YTD: ${ytdTotal} employees across ${ytdCount} notices. Texas only — not national.`,
    };
  } catch (err) {
    console.warn(`[refresh] Texas WARN fetch failed: ${err.message}; keeping last good value`);
    const last = prev?.warn;
    return last && last.ytdTotal != null
      ? { ...last, ok: false, stale: true, note: `Last good value (fetch failed: ${err.message}).` }
      : {
          ok: false, stale: false, state: "TX", ytdTotal: null, ytdCount: null, recent: [], fetchedAt: null,
          note: `Unavailable (${err.message}).`, sourceName: "Texas WARN Notices (Texas Workforce Commission)", sourceUrl: WARN_TX_PAGE,
        };
  }
}

// Sources that are auto-fetched vs maintained as latest-published + projections.
const SOURCE_MANIFEST = [
  { key: "bls_unemployment", name: "BLS unemployment rate", mode: "auto-fetch", feed: "BLS Public Data API" },
  { key: "cbp_encounters", name: "CBP Nationwide Encounters", mode: "auto-fetch", feed: "CBP Nationwide Encounters (CSV)" },
  { key: "ice_stats", name: "ICE enforcement & removals", mode: "published-report", feed: "ICE ERO statistics / annual report" },
  { key: "uscis_h1b", name: "USCIS H-1B Employer Data Hub", mode: "published-file", feed: "USCIS H-1B Employer Data Hub (CSV)" },
  { key: "dos_visa", name: "State Dept visa statistics", mode: "published-table", feed: "State Dept monthly NIV/IV tables" },
  { key: "dol_lca", name: "DOL OFLC disclosure data", mode: "published-file", feed: "DOL OFLC disclosure data" },
  { key: "warn_layoffs", name: "State WARN layoff notices", mode: "published-portal", feed: "State WARN portals" },
  { key: "eoir_caseload", name: "Immigration court caseload (EOIR)", mode: "auto-fetch", feed: "EOIR adjudication statistics (PDF table)" },
];

/**
 * Append the current CBP reporting month to the growing historical archive.
 * Upserts by reporting period so re-runs don't duplicate or lose earlier points.
 */
async function updateHistory(cbp) {
  if (!cbp?.ok || cbp.currentFyYtd == null || !cbp.reportingMonthLabel) return null;
  let hist = { cbpNationwideYtd: [] };
  try {
    hist = JSON.parse(await readFile(HISTORY_OUT, "utf8"));
  } catch {
    /* none yet — start fresh */
  }
  const series = hist.cbpNationwideYtd ?? [];
  const point = {
    period: cbp.reportingMonthLabel,
    month: cbp.reportingMonth ?? null,
    order: CBP_MONTH_ORDER[cbp.reportingMonth] ?? 99,
    fy: cbp.currentFy,
    cbpNationwideYtd: cbp.currentFyYtd,
    publishedFolder: null,
    backfilled: false,
  };
  const idx = series.findIndex((s) => s.period === point.period);
  if (idx >= 0) series[idx] = { ...series[idx], ...point };
  else series.push(point);
  series.sort((a, b) => a.fy - b.fy || (a.order ?? 99) - (b.order ?? 99));

  const payload = {
    note:
      "Real historical archive. cbpNationwideYtd is the cumulative nationwide encounters year-to-date at each CBP monthly release (summed from CBP's published CSVs). Appended on each scheduled refresh.",
    lastUpdated: new Date().toISOString(),
    cbpNationwideYtd: series,
  };
  await writeFile(HISTORY_OUT, JSON.stringify(payload, null, 2) + "\n", "utf8");
  return series.length;
}

async function main() {
  const startedAt = new Date().toISOString();
  const prev = await loadPrevious();
  const errors = [];

  // --- auto-fetched feeds ---
  const bls = await fetchBlsUnemployment(prev);
  if (!bls.ok) errors.push(`bls_unemployment: ${bls.note ?? "fetch failed"}`);

  const cbp = await fetchCbpEncounters(prev);
  // CBP is best-effort: a hard failure with NO last-good value is a real error;
  // serving the last good value (stale) is a warning surfaced in the manifest.
  if (!cbp.ok && !cbp.stale && cbp.currentFyYtd == null) {
    errors.push(`cbp_encounters: ${cbp.note ?? "fetch failed"}`);
  }

  const warn = await fetchWarnTexas(prev);
  // WARN (Texas only) is best-effort, same policy as CBP.
  if (!warn.ok && !warn.stale && warn.ytdTotal == null) {
    errors.push(`warn_texas: ${warn.note ?? "fetch failed"}`);
  }

  // EOIR caseload keeps its last good value on failure. A failure is reported by
  // the eoir-caseload event adapter, which names it on the site's health line,
  // rather than here, where any error would also hold back the newsletter.
  const eoir = await fetchEoirCaseload(prev, fetchWithTimeout);

  // Overall health gates the scheduled production rebuild. BLS is the canonical
  // near-live check; CBP is best-effort (the build keeps last-good on failure).
  const ok = bls.ok;
  const finishedAt = new Date().toISOString();

  const manifest = SOURCE_MANIFEST.map((s) => {
    if (s.key === "bls_unemployment") {
      return { ...s, auto: true, status: bls.ok ? "ok" : "stale", lastFetchedAt: bls.fetchedAt, lastError: bls.ok ? null : bls.note ?? "fetch failed" };
    }
    if (s.key === "cbp_encounters") {
      return { ...s, auto: true, status: cbp.ok ? "ok" : cbp.stale ? "stale" : "manual", lastFetchedAt: cbp.fetchedAt ?? null, lastError: cbp.ok ? null : cbp.note ?? null };
    }
    if (s.key === "eoir_caseload") {
      return { ...s, auto: true, status: eoir.ok ? "ok" : eoir.stale ? "stale" : "manual", lastFetchedAt: eoir.fetchedAt ?? null, lastError: eoir.ok ? null : eoir.note ?? null };
    }
    if (s.key === "warn_layoffs") {
      return {
        ...s,
        mode: "auto-fetch (partial)",
        feed: "Texas via data.texas.gov (Socrata), TX only; other states curated",
        auto: true,
        status: warn.ok ? "ok" : warn.stale ? "stale" : "manual",
        lastFetchedAt: warn.fetchedAt ?? null,
        lastError: warn.ok ? null : warn.note ?? null,
      };
    }
    return { ...s, auto: s.mode === "auto-fetch", status: "manual", lastFetchedAt: null, lastError: null };
  });

  const payload = {
    generatedAt: finishedAt,
    startedAt,
    finishedAt,
    ok,
    errors,
    note: "generatedAt is when this pipeline last ran. It is NOT a claim that the underlying datasets are real-time.",
    bls,
    cbp,
    warn,
    eoir,
    manifest,
  };

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload, null, 2) + "\n", "utf8");
  await mkdir(dirname(PUBLIC_OUT), { recursive: true });
  await writeFile(PUBLIC_OUT, JSON.stringify(payload, null, 2) + "\n", "utf8");

  // Append this month's CBP figure to the growing historical archive.
  const histLen = await updateHistory(cbp);
  if (histLen) console.log(`[refresh] history archive now has ${histLen} CBP monthly points`);

  const cbpLog = cbp.ok
    ? `CBP FY${cbp.currentFy} YTD ${cbp.currentFyYtd?.toLocaleString?.() ?? cbp.currentFyYtd} (through ${cbp.reportingMonthLabel})`
    : `CBP ${cbp.stale ? "STALE (last good)" : "unavailable"}`;
  const warnLog = warn.ok
    ? `WARN-TX ${warn.ytdYear} YTD ${warn.ytdTotal?.toLocaleString?.() ?? warn.ytdTotal} (${warn.ytdCount} notices)`
    : `WARN-TX ${warn.stale ? "STALE (last good)" : "unavailable"}`;
  const eoirLog = eoir.ok
    ? `EOIR FY${eoir.fy} pending ${eoir.pending?.toLocaleString?.() ?? eoir.pending} (generated ${eoir.dataGenerated})`
    : `EOIR ${eoir.stale ? "STALE (last good)" : "unavailable"}`;
  if (ok) {
    console.log(`[refresh] OK — BLS ${bls.period} (fetched ${bls.fetchedAt}) · ${cbpLog} · ${warnLog} · ${eoirLog}`);
  } else {
    // Surface failures clearly (and in GitHub Actions job logs).
    console.error(`[refresh] COMPLETED WITH ERRORS:`);
    for (const e of errors) console.error(`  - ${e}`);
    if (process.env.GITHUB_ACTIONS === "true") {
      for (const e of errors) console.log(`::warning::refresh failure: ${e}`);
    }
  }
}

main().catch((err) => {
  // Never crash the build because a public feed is down — log and move on.
  console.error(`[refresh] unexpected error (continuing): ${err.stack || err.message}`);
  if (process.env.GITHUB_ACTIONS === "true") console.log(`::error::refresh crashed: ${err.message}`);
  process.exit(0);
});
