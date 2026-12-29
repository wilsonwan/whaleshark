import { useLayoutEffect, useSyncExternalStore, type FocusEvent, type RefObject } from "react";
import { useSettings } from "./context";
import { countOf, type Draft, type Drafts, type Given } from "./drafts";

/** The words of a field, which are kept for as long as the dialog is open. */
export function useDraft(
  name: string,
  label: string,
  field: RefObject<HTMLElement | null>,
  given: Omit<Given, "isOff" | "element">,
) {
  const { drafts, locked, section } = useSettings();
  const draft = drafts.of(name, { label, section });
  const { written, from, isSaving, failure, gaveBack } = useSyncExternalStore(
    drafts.subscribe,
    draft.read,
  );
  const isOff = locked !== undefined;
  useLayoutEffect(() => {
    draft.give({ ...given, isOff, element: () => field.current });
  });
  const value = written ?? given.text;
  const count = countOf(value);
  const isUnsaved = written !== undefined;
  /** Another device changed the text after the words were begun. */
  const isStale = isUnsaved && !isSaving && from !== given.text;
  return {
    draft,
    onBlur: savesOnLeaving(drafts, draft),
    gaveBack,
    value,
    count,
    over: Math.max(0, count - given.limit),
    isUnsaved,
    isSaving,
    isStale,
    isOff,
    failure: isStale ? "" : failure,
  };
}

/** Saves the words when the person leaves the field, and not when they go to another window. */
function savesOnLeaving(drafts: Drafts, draft: Draft) {
  return (event: FocusEvent<HTMLElement>) => {
    const { currentTarget, target, relatedTarget } = event;
    if (relatedTarget instanceof Node && currentTarget.contains(relatedTarget)) return;
    if (target === document.activeElement || drafts.isAsking) return;
    if (!draft.read().failure) void draft.save();
  };
}
