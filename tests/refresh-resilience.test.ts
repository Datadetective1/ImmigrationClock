import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { restoreRetainedImpact } from "../scripts/retained-impact";
import { missingStateSnapshots } from "../scripts/warn-coverage";
import { usableRegisterBody } from "@/domains/graph/adapters/federal-register-api";
import { putSourceText } from "@/lib/source-text";
import type { ImmigrationEvent } from "@/domains/graph/events";

const dirs: string[] = [];
function store() {
  const dir = mkdtempSync(join(tmpdir(), "ic-refresh-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const event: ImmigrationEvent = {
  id: "federal_register:2026-test",
  sourceKey: "federal_register", classification: "proposed_rule",
  title: "Optional Practical Training Fees", summary: "A proposal concerning fees.",
  publishedAt: "2026-10-08", lastVerifiedAt: "2026-12-31",
  sourceUrl: "https://www.federalregister.gov/documents/example",
  severity: "notable", entities: [], reviewStatus: "auto",
};
const source = {
  id: event.id, textUrl: event.sourceUrl + ".txt", retrievedAt: "2026-10-09",
  adapter: "federal-register@2", normalized: "This proposed rule applies to H-1B nonimmigrant workers.",
};

describe("metadata-only refresh", () => {
  it("re-extracts from verified text without altering the dates or claiming another retrieval", () => {
    const dir = store();
    putSourceText(source, dir);
    const [restored] = restoreRetainedImpact([event], dir);
    expect(restored.lastVerifiedAt).toBe(event.lastVerifiedAt);
    expect(restored.sourceDocument?.retrievedAt).toBe(source.retrievedAt);
    expect(restored.impact?.visaCategories.map(v => v.entityId)).toContain("visa:h-1b");
    expect(restoreRetainedImpact([restored], dir)[0]).toBe(restored);
  });

  it("never invents a receipt or evidence for an unknown document", () => {
    expect(restoreRetainedImpact([event], store())[0]).toBe(event);
  });

  it("rejects damaged text even when the character count matches", () => {
    const dir = store();
    const ref = putSourceText(source, dir);
    writeFileSync(join(dir, ref.file), source.normalized.replace("H-1B", "H-2B"));
    expect(() => restoreRetainedImpact([event], dir)).toThrow("Cannot verify retained");
  });

  it("does not mistake a successful HTTP response for a document", () => {
    expect(usableRegisterBody("<title>Federal Register :: Request Access</title>")).toBe(false);
    expect(usableRegisterBody("   ")).toBe(false);
    expect(usableRegisterBody(source.normalized)).toBe(true);
  });
});

describe("WARN coverage when a feed disappears", () => {
  const ca = { state: "CA", employer: "Sample", employees: 14 };
  const tx = { ...ca, state: "TX" };
  const previous = {
    generatedAt: "2026-12-30T10:00:00Z", notices: [ca, tx],
    states: ["CA", "TX"].map(code => ({
      code, noticeCount: 1, agency: "Example", pageUrl: "https://example.org/", datasetUrl: "https://example.org/data",
    })),
  };
  it("retains only the absent state and keeps the original as-of date on repeat failures", () => {
    const rows = missingStateSnapshots([tx], previous);
    expect(rows.map(r => r.code)).toEqual(["CA"]);
    expect(rows[0].rows).toEqual([ca]);
    const next = { ...previous, generatedAt: "2026-12-31T10:00:00Z",
      states: [{ ...previous.states[0], ...rows[0].meta }, previous.states[1]] };
    expect(missingStateSnapshots([tx], next)[0].meta.carriedFrom).toBe(previous.generatedAt);
  });
  it("never mixes in old records after recovery", () => {
    expect(missingStateSnapshots([tx, { ...ca, employees: 18 }], previous)).toEqual([]);
  });
  it("does not publish a partial state as if it were complete", () => {
    expect(() => missingStateSnapshots([tx], { ...previous, notices: [tx] })).toThrow("Incomplete previous");
  });
});
