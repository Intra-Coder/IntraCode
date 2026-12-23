import type { ApprovedReferenceRefusalReason } from "@software-factory/core";
import type { FactoryStore } from "@software-factory/store";

export async function recordApprovedReferenceRejectedEvent(
  store: FactoryStore,
  input: {
    projectId: string;
    reasons: readonly ApprovedReferenceRefusalReason[];
  },
): Promise<void> {
  if (typeof store.addEvent !== "function") return;
  try {
    await store.addEvent(null, "approved-reference.rejected", {
      projectId: input.projectId,
      reasons: [...input.reasons],
      validation: { ok: false },
    });
  } catch {
    // Rejection auditing must not hide the deterministic validation response.
  }
}
