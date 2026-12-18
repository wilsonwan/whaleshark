let mounted: { session: string; element: HTMLTextAreaElement } | null = null;
let pending: { session: string; from: Element | null } | null = null;

function focusUnmoved(from: Element | null) {
  const now = document.activeElement;
  return now === null || now === document.body || now === from;
}

export function registerComposer(session: string, element: HTMLTextAreaElement | null) {
  if (element) {
    mounted = { session, element };
    if (pending?.session === session) {
      const { from } = pending;
      pending = null;
      if (focusUnmoved(from)) element.focus();
    }
  } else if (mounted?.session === session) {
    mounted = null;
  }
}

/** The composer of a session, while it is drawn. */
export function composerOf(session: string): HTMLTextAreaElement | null {
  return mounted?.session === session && mounted.element.isConnected ? mounted.element : null;
}

/**
  Puts focus in a session's composer, now or as soon as it is drawn. A composer drawn later takes
  focus only if focus has not moved to another element in the meantime.
*/
export function focusComposer(session: string) {
  const element = composerOf(session);
  if (element) element.focus();
  else
    pending = {
      session,
      from: typeof document === "undefined" ? null : document.activeElement,
    };
}

/** For tests: forgets the composer and any focus asked for. */
export function resetComposerFocus() {
  mounted = null;
  pending = null;
}
