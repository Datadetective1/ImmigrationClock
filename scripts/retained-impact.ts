import { validateEvent, type ImmigrationEvent } from "../src/domains/graph/events";
import { extractImpact } from "../src/domains/graph/extract-impact";
import { hashText, readIndex, safeFileName, sourceTextFor } from "../src/lib/source-text";
import { usableRegisterBody } from "../src/domains/graph/adapters/federal-register-api";

// A successful metadata refresh isn't necessarily a successful text refresh.
// Reconcile *after* deduplication: this repairs old gaps as well as new ones,
// including records which are now outside the fetch window. Never copy tags
// from a previous classification or re-date text we did not fetch today.
export function restoreRetainedImpact(events: ImmigrationEvent[], dir?: string): ImmigrationEvent[] {
  const { documents } = readIndex(dir);
  return events.map((e) => {
    if (e.sourceKey !== "federal_register") return e;
    const ref = documents[e.id];
    if (!ref || e.sourceDocument?.contentHash === ref.contentHash) return e;
    const body = sourceTextFor(e.id, dir);
    if (ref.id !== e.id || ref.file !== safeFileName(e.id) || !body ||
        body.length !== ref.characters || hashText(body) !== ref.contentHash || !usableRegisterBody(body)) {
      throw new Error(`Cannot verify retained Federal Register text for ${e.id}`);
    }
    const { file, textUrl, contentHash, characters, retrievedAt, adapter } = ref;
    const executive = e.classification === "executive_action";
    const repaired: ImmigrationEvent = {
      ...e,
      sourceDocument: { file, textUrl, contentHash, characters, retrievedAt, adapter },
      impact: extractImpact({
        title: e.title,
        abstract: e.summary === "No abstract was published with this document." ? null : e.summary,
        body,
        agencyIds: executive ? [] : e.entities.filter(l => l.relation === "issued_by").map(l => l.entityId),
        effectiveAt: executive ? null : e.effectiveAt,
      }),
    };
    const errors = validateEvent(repaired);
    if (errors.length) throw new Error(`Invalid restored record ${e.id}: ${errors.join("; ")}`);
    return repaired;
  });
}
