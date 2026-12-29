const mounted = new Map<string, HTMLTextAreaElement>();
let pending: { session: string; from: Element | null; caret?: "end" } | null = null;

function focusUnmoved(from: Element | null) {
  const now = document.activeElement;
  return now === null || now === document.body || now === from;
}

function focusAt(element: HTMLTextAreaElement, caret?: "end") {
  element.focus();
  if (caret) element.setSelectionRange(element.value.length, element.value.length);
}

export function registerComposer(session: string, element: HTMLTextAreaElement | null) {
  if (element) {
    mounted.set(session, element);
    if (pending?.session === session) {
      const { from, caret } = pending;
      pending = null;
      if (focusUnmoved(from)) focusAt(element, caret);
    }
  } else mounted.delete(session);
}

/** The composer of a session, while it is drawn. */
export function composerOf(session: string): HTMLTextAreaElement | null {
  const element = mounted.get(session);
  return element?.isConnected ? element : null;
}

/** Whether an element is the message box of any session on the page. */
export const isMessageBox = (element: EventTarget | null) =>
  [...mounted.values()].some((box) => box === element);

/**
  Puts focus in a session's composer, now or as soon as it is drawn. A composer drawn later takes
  focus only if focus has not moved to another element in the meantime. The caret goes to the end of
  the text when asked.
*/
export function focusComposer(session: string, caret?: "end") {
  const element = composerOf(session);
  if (element) focusAt(element, caret);
  else
    pending = {
      session,
      ...(caret && { caret }),
      from: typeof document === "undefined" ? null : document.activeElement,
    };
}

/** For tests: forgets every composer and any focus asked for. */
export function resetComposerFocus() {
  mounted.clear();
  pending = null;
}
