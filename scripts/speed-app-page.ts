/**
 * These functions run in the page of the app: each is sent there alone, so it can use nothing of
 * this file. They read what the app draws and do not change it.
 */

interface Watched extends Window {
  timed?: Promise<number>;
  touched?: () => { messages: number; rows: number };
}

export const sizeOf = () => ({ width: innerWidth, height: innerHeight });

/** Where to press on the first of these elements that has these words, once it is there and still. */
export async function placeOf({ selector, words }: { selector: string; words: string }) {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const end = performance.now() + 30_000;
  let last = "";
  while (performance.now() < end) {
    const element = [...document.querySelectorAll(selector)].find(({ textContent }) =>
      textContent.includes(words),
    );
    if (element) {
      element.scrollIntoView({ block: "nearest" });
      const { left, top, width, height } = element.getBoundingClientRect();
      const x = left + Math.min(width / 2, 40);
      const y = top + Math.min(height / 2, 12);
      const isSeen = element.contains(document.elementFromPoint(x, y));
      if (isSeen && last === `${x} ${y}`) return { x, y };
      last = isSeen ? `${x} ${y}` : "";
    }
    await frame();
    await frame();
  }
  throw new Error(`The page shows no “${words}” in ${selector}`);
}

/**
 * Waits for the next press, and then until the message with the number `last` is on the screen in
 * a conversation of the element `inside`, with at least `rows` rows of the project pane. `timed` then gives the milliseconds from the press
 * until the frame with all of it was drawn.
 */
export function timePress({ last, rows, inside }: { last: number; rows: number; inside: string }) {
  const isOnScreen = (element: Element | null | undefined) => {
    if (!element) return false;
    const { top, bottom, width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && bottom > 0 && top < innerHeight;
  };
  const isThere = () =>
    isOnScreen(
      document.querySelector(`${inside} [aria-label="Conversation"] [data-seq="${last}"]`),
    ) &&
    (rows === 0 || document.querySelectorAll(`aside[aria-label="Project pane"] li`).length >= rows);
  (window as Watched).timed = new Promise((resolve, reject) => {
    addEventListener(
      "pointerdown",
      ({ timeStamp }) => {
        const drawn = () => resolve(performance.now() - timeStamp);
        const look = () => {
          if (isThere()) setTimeout(drawn);
          else if (performance.now() - timeStamp > 30_000)
            reject(new Error(`The message ${last} was not drawn`));
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      },
      { capture: true, once: true },
    );
  });
}

/** Waits for the next key. `timed` then gives the milliseconds until the frame with its letter. */
export function timeKey({ field }: { field: string }) {
  (window as Watched).timed = new Promise((resolve, reject) => {
    addEventListener(
      "keydown",
      ({ timeStamp, key, target }) => {
        const before = (target as HTMLTextAreaElement).value;
        const drawn = () => resolve(performance.now() - timeStamp);
        const look = () => {
          const { value } = document.querySelector<HTMLTextAreaElement>(field)!;
          if (value.length === before.length + key.length) setTimeout(drawn);
          else if (performance.now() - timeStamp > 30_000)
            reject(new Error("The message box did not take the letter"));
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      },
      { capture: true, once: true },
    );
  });
}

export const timed = () => (window as Watched).timed!;

/** Notes from now on which messages of the chat and which rows of the pane change in the page. */
export function watchChanges() {
  const messages = new Set<string>();
  const rows = new Set<string>();
  const note = (element: Element | null) => {
    const message = element?.closest('[aria-label="Conversation"] [data-seq]');
    if (message) messages.add(message.getAttribute("data-seq")!);
    const row = element?.closest('aside[aria-label="Project pane"] li');
    const thread = row?.querySelector("[data-thread]")?.getAttribute("data-thread");
    if (row) rows.add(thread ?? row.querySelector("span span")?.textContent ?? row.textContent);
  };
  const observer = new MutationObserver((changes) => {
    for (const { target, addedNodes } of changes) {
      note(target instanceof Element ? target : target.parentElement);
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        note(node);
        for (const inside of node.querySelectorAll("[data-seq], li")) note(inside);
      }
    }
  });
  observer.observe(document.body, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  (window as Watched).touched = () => {
    observer.disconnect();
    return { messages: messages.size, rows: rows.size };
  };
}

export const touched = () => (window as Watched).touched!();
