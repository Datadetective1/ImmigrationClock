import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CHARGEABILITY, FORECAST_PATH, cutoffFor, formatCutoff, getBulletin, rowsFor, type Bulletin,
} from "@/lib/visa-bulletin";
import { SITE } from "@/lib/site";
import { publicComparison, shareComparison } from "@/lib/visa-bulletin/comparison";
import { ForecastComparison } from "@/components/ForecastComparison";
import { PriorityDateForecast } from "@/components/PriorityDateForecast";

const dec = getBulletin("2026-12") as Bulletin;
const nov = getBulletin("2026-11") as Bulletin;

describe("Public cutoffs on the green card forecast", () => {
  it("checks all 75 category and chargeability pairs against both published tables", () => {
    let count = 0;
    for (const section of ["family", "employment"] as const) {
      for (const row of rowsFor(section)) for (const country of CHARGEABILITY) {
        const card = publicComparison(section, row, country, dec, nov)!;
        expect(card.before.source).toBe(nov.sourceUrl);
        expect(card.after.source).toBe(dec.sourceUrl);
        for (const [i, chart] of (["finalAction", "filing"] as const).entries()) {
          expect(card.lines[i].before).toBe(formatCutoff(cutoffFor(nov, section, chart, row, country)));
          expect(card.lines[i].after).toBe(formatCutoff(cutoffFor(dec, section, chart, row, country)));
        }
        count++;
      }
    }
    expect(count).toBe(75);
  });
  it("keeps movement and a current filing chart distinct", () => {
    const card = publicComparison("family", "F2A", "mexico", dec)!;
    expect(card.lines[0]).toMatchObject({ before: "Apr 22, 2026", after: "May 22, 2026", change: "Moved forward" });
    expect(card.lines[1]).toMatchObject({ before: "Current", after: "Current", change: "No change" });
  });
  it("handles a cutoff moving back and visa numbers becoming unavailable", () => {
    const revised = structuredClone(dec);
    revised.family.finalAction.F2A.mexico = "2026-03-22";
    revised.family.filing.F2A.mexico = "U";
    expect(publicComparison("family", "F2A", "mexico", revised)!.lines.map((l) => l.change))
      .toEqual(["Moved back", "Now unavailable"]);
  });
  it("does not compare nonadjacent, missing or unverified months", () => {
    for (const p of [null, getBulletin("2026-10"), { ...nov, verifiedAt: "" }]) {
      expect(publicComparison("employment", "EB2", "india", dec, p)).toBeNull();
    }
    expect(publicComparison("family", "EB2", "india", dec)).toBeNull();
    expect(publicComparison("employment", "EB2", "india", null)).toBeNull();
  });
  it("handles the calendar year change without a hardcoded month", () => {
    const next = { ...dec, id: "2027-01", label: "January 2027" };
    expect(publicComparison("employment", "EB2", "india", next)?.before.label).toBe("December 2026");
  });
  it("does not invent a comparison with an invalid cell", () => {
    const corrupted = structuredClone(dec);
    corrupted.employment.filing.EB2.india = "2026-02-31";
    expect(publicComparison("employment", "EB2", "india", corrupted)).toBeNull();
  });
  it("shares only the public comparison and a clean canonical URL", () => {
    const card = publicComparison("employment", "EB2", "india", dec)!;
    const payload = shareComparison({ ...card, ...{ date: "2019-09-09", email: "private@example.com", estimate: "2095" } });
    expect(payload.url).toBe(SITE.url + FORECAST_PATH);
    expect(payload.text).toContain("Nov 1, 2013");
    expect(payload.text).toContain("Jan 15, 2015");
    expect(JSON.stringify(payload)).not.toMatch(/2019-09-09|private@example|2095|\?date=|#date/);
    const html = renderToStaticMarkup(createElement(ForecastComparison, { card }));
    expect(html).toContain("Share comparison");
    expect(html).toContain("Save image");
  });
  it("renders public data and the opt-in in the initial HTML without a visitor date", () => {
    const html = renderToStaticMarkup(createElement(PriorityDateForecast, {
      initial: { section: "family", row: "F2A", country: "mexico" }, alertTrialDays: 30,
    }));
    expect(html).toContain("Visa Bulletin comparison");
    expect(html).toContain("F2A · Mexico");
    expect(html).toContain("balert-forecast-email");
    expect(html).toContain("Email me the next bulletin dates for free");
    expect(html).not.toContain('checked=""');
    expect(html.match(/data-testid="bulletin-alert-signup"/g)).toHaveLength(1);
  });
});
