const actions = new WeakMap<Element, () => void>();

export function registerSendNext(field: HTMLTextAreaElement, send: () => void) {
  actions.set(field, send);
  return () => {
    actions.delete(field);
  };
}

export function focusedSendNext() {
  const field = typeof document !== "undefined" && document.activeElement;
  if (field && field.getAttribute("aria-busy") !== "true") return actions.get(field);
}
