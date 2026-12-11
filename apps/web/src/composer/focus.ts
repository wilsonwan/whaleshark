/*
  The composer of the open session, so focus can be put in it: when a session opens from the
  command palette, and when the approvals panel goes with focus inside it.
*/

let mounted: { session: string; element: HTMLTextAreaElement } | null = null;
/** A session whose composer takes focus as soon as it is drawn. */
let pending: string | null = null;

/** Called by the composer as it is drawn and removed. */
export function registerComposer(session: string, element: HTMLTextAreaElement | null) {
  if (element) {
    mounted = { session, element };
    if (pending === session) {
      pending = null;
      element.focus();
    }
  } else if (mounted?.session === session) {
    mounted = null;
  }
}

/** The composer of a session, while it is drawn. */
export function composerOf(session: string): HTMLTextAreaElement | null {
  return mounted?.session === session && mounted.element.isConnected ? mounted.element : null;
}

/** Puts focus in a session's composer, now or as soon as it is drawn. */
export function focusComposer(session: string) {
  const element = composerOf(session);
  if (element) element.focus();
  else pending = session;
}

/** For tests: forgets the composer and any focus asked for. */
export function resetComposerFocus() {
  mounted = null;
  pending = null;
}
