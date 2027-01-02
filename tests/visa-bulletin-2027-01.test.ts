// Source: January 2027 State Department bulletin, pp. 2–6.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getBulletin, previousBulletin, checkDate } from "@/lib/visa-bulletin";
import { parseIncoming, insertIntoData } from "@/lib/visa-bulletin/incoming";
import { publicComparison } from "@/lib/visa-bulletin/comparison";
import { feedMonth } from "@/lib/visa-bulletin/feed";

describe("January 2027 Visa Bulletin", () => {
  const jan = getBulletin("2027-01")!;
  const dec = getBulletin("2026-12")!;
  it("preserves the checked source and all four charts, without duplicate imports", () => {
    const incoming = parseIncoming(readFileSync("data/visa-bulletin-incoming/2027-01.txt", "utf8"));
    expect(jan).toEqual(incoming.bulletin);
    expect(previousBulletin(jan)).toEqual(dec);
    expect(() => insertIntoData(readFileSync("src/lib/visa-bulletin/data.ts", "utf8"), incoming)).toThrow(/already/);
  });
  it("keeps the old F2A Mexico result in the archive and applies the new strict cutoff", () => {
    expect(feedMonth(dec).dates.family.F2A!.mexico.finalAction).toBe("2026-05-22");
    const cell = feedMonth(jan).dates.family.F2A!.mexico;
    expect(cell).toEqual({ finalAction: "2026-06-22", filing: "C" });
    expect(checkDate("2026-06-01", cell.finalAction).kind).toBe("before-cutoff");
    expect(checkDate("2026-06-22", cell.finalAction).kind).toBe("after-cutoff");
  });
  it("shows separate action and filing movement across the calendar year", () => {
    const card = publicComparison("employment", "EB2", "india", jan, dec)!;
    expect(card.lines[0]).toMatchObject({ before: "Nov 1, 2013", after: "Mar 1, 2014", change: "Moved forward" });
    expect(card.lines[1]).toMatchObject({ before: "Jan 15, 2015", after: "Jan 15, 2015", change: "No change" });
    expect(jan.family.filing.F3.philippines).toBe("2007-01-01");
    expect(jan.employment.filing.EB2.all).toBe("2026-08-15");
  });
});
