import type { EventRecord } from "./log.js";

// A short write can end exactly between the grant and its signed evidence.
// Neither request state nor budgets should settle that incomplete decision.
export function completeGrant(
  grant: EventRecord,
  next: EventRecord | undefined,
  actionClass: unknown = grant.payload?.["class"],
): boolean {
  if (actionClass !== "zzz.handle.claim") return true;
  return next?.event === "grant.signed" && next.actor === grant.actor &&
    next.action_key === grant.action_key && next.payload?.["action_key"] === grant.action_key &&
    next.prev === grant.hash;
}
