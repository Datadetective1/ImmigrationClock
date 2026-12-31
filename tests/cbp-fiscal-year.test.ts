import { describe, expect, it } from "vitest";
import {
  cbpLastComplete, cbpLatestChange, cbpMonthlyInflows, cbpYtdSpark, type HistoryPoint,
} from "../src/lib/history";

const sep: HistoryPoint = { period: "September 2026", month: "SEP", fy: 2026, cbpNationwideYtd: 382490 };
const oct: HistoryPoint = { period: "October 2026", month: "OCT", fy: 2027, cbpNationwideYtd: 27890 };
const nov: HistoryPoint = { period: "November 2026", month: "NOV", fy: 2027, cbpNationwideYtd: 54950 };
const rows = [sep, oct, nov];
// Cross-check fixtures: these are NOT a substitute for a current monthly release.
const feed = {
  ok: true, stale: false, currentFy: 2027, currentFyYtd: 54950,
  reportingMonthLabel: "November 2026", monthlyTotals: { OCT: 27890, NOV: 27060 },
};

describe("CBP nationwide fiscal-year boundaries", () => {
  it("counts the first month from zero even without any prior history", () => {
    expect(cbpMonthlyInflows([oct])).toEqual([{ period: oct.period, month: "OCT", fy: 2027, inflow: 27890 }]);
    expect(cbpMonthlyInflows(rows).map((m) => m.inflow)).toEqual([27890, 27060]);
    expect(cbpLatestChange([sep, oct], feed)).toMatchObject({ latestInflow: 27890, inflowDeltaPct: null });
  });
  it("does not join two fiscal years in a cumulative chart", () => {
    expect(cbpYtdSpark(rows).map((p) => p.value)).toEqual([27890, 54950]);
    expect(cbpLastComplete(rows)).toEqual(sep);
    expect(cbpLatestChange([sep], feed)?.complete).toBe(true);
  });
  it("allows a matched, single-release comparison", () => {
    const change = cbpLatestChange(rows, feed);
    expect(change).toMatchObject({ fiscalYear: 2027, complete: false, cumulative: 54950, prevInflow: 27890, latestInflow: 27060 });
    expect(change?.inflowDeltaPct).toBeCloseTo(-2.976, 3);
  });
  it.each([
    { ...feed, stale: true }, { ...feed, ok: false }, { ...feed, currentFy: 2026 },
    { ...feed, currentFyYtd: 1 }, { ...feed, reportingMonthLabel: "November 2025" },
    { ...feed, monthlyTotals: null }, { ...feed, monthlyTotals: { OCT: 27891, NOV: 27059 } },
  ])("omits both direction and percentage without matching evidence %#", (release) => {
    expect(cbpLatestChange(rows, release)).toMatchObject({ latestInflow: 27060, prevInflow: null, inflowDeltaPct: null });
  });
  it("does not bridge gaps, duplicate months, negative revisions or missing inputs", () => {
    expect(cbpLatestChange([], feed)).toBeNull();
    expect(cbpLatestChange([oct, { ...nov, month: null }], feed)).toBeNull();
    expect(cbpLatestChange([oct, { ...nov, fy: 2026 }], feed)).toBeNull();
    for (const input of [[sep, nov], [oct, nov, nov], [oct, { ...nov, cbpNationwideYtd: 1 }]]) {
      expect(cbpLatestChange(input, feed)).toMatchObject({ latestInflow: null, inflowDeltaPct: null });
    }
  });
  it("suppresses a zero denominator but permits a real drop to zero", () => {
    const zero = { ...oct, cbpNationwideYtd: 0 };
    expect(cbpLatestChange([zero, nov], { ...feed, monthlyTotals: { OCT: 0, NOV: 54950 } })?.inflowDeltaPct).toBeNull();
    expect(cbpLatestChange([oct, { ...nov, cbpNationwideYtd: 27890 }],
      { ...feed, currentFyYtd: 27890, monthlyTotals: { OCT: 27890, NOV: 0 } })?.inflowDeltaPct).toBe(-100);
  });
  it("keeps December and January in the same fiscal year", () => {
    const dec = { ...oct, month: "DEC", period: "December 2026", cbpNationwideYtd: 70000 };
    const jan = { ...oct, month: "JAN", period: "January 2027", cbpNationwideYtd: 93000 };
    expect(cbpLatestChange([nov, dec, jan], {
      ...feed, currentFyYtd: 93000, reportingMonthLabel: jan.period,
      monthlyTotals: { ...feed.monthlyTotals, DEC: 15050, JAN: 23000 },
    })).toMatchObject({ latestInflow: 23000, prevInflow: 15050, fiscalYear: 2027 });
  });
});
