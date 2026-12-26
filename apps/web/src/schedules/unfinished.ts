import type { Draft, Written } from "./Editor";
import type { Schedules } from "./source";

const unfinished = new WeakMap<Schedules, Map<string, Written>>();

export const draftKey = (draft?: Draft) => (draft ? JSON.stringify(draft) : "");

/** What was written in a new automation that started with `draft`, and was neither saved nor cancelled. */
export const unfinishedAutomation = (store: Schedules, draft?: Draft) =>
  unfinished.get(store)?.get(draftKey(draft));

/** Adds `values` to what is kept. */
export function keepUnfinishedAutomation(
  store: Schedules,
  draft: Draft | undefined,
  values: Written,
) {
  const kept = unfinished.get(store) ?? new Map<string, Written>();
  unfinished.set(store, kept);
  kept.set(draftKey(draft), { ...kept.get(draftKey(draft)), ...values });
}

export function forgetUnfinishedAutomation(store: Schedules, draft?: Draft) {
  unfinished.get(store)?.delete(draftKey(draft));
}
