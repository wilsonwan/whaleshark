let mounted: { session: string; element: HTMLTextAreaElement } | null = null;
let pending: string | null = null;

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

export function composerOf(session: string): HTMLTextAreaElement | null {
  return mounted?.session === session && mounted.element.isConnected ? mounted.element : null;
}

/** Puts focus in a session's composer, now or as soon as it is drawn. */
export function focusComposer(session: string) {
  const element = composerOf(session);
  if (element) element.focus();
  else pending = session;
}

export function resetComposerFocus() {
  mounted = null;
  pending = null;
}
