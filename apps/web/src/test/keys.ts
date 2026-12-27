import { fireEvent } from "@testing-library/react";

export function handledShortcut(target: Element, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    ...modifiers,
    bubbles: true,
    cancelable: true,
  });
  event.preventDefault();
  fireEvent(target, event);
}
