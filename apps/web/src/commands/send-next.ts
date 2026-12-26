const actions = new WeakMap<Element, () => void>();

export function registerSendNext(field: HTMLTextAreaElement, send: () => void) {
  actions.set(field, send);
  return () => {
    actions.delete(field);
  };
}

export function focusedSendNext() {
  return typeof document !== "undefined" && document.activeElement
    ? actions.get(document.activeElement)
    : undefined;
}
