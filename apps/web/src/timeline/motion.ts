const duration = 200;
const easing = "cubic-bezier(0.2, 0, 0, 1)";
/** How far a sent message rises when nothing above it has to make room. */
const rise = 16;
/** Room beside and above a row for what it draws outside its box. */
const outside = "-8px -100vw";

interface Box {
  top: number;
  height: number;
}

export interface Before {
  children: ReadonlySet<Element>;
  boxes: ReadonlyMap<Element, Box>;
}

const boxOf = (element: Element): Box => {
  const { top, height } = element.getBoundingClientRect();
  return { top, height };
};

const partsOf = (row: Element) => row.querySelectorAll("[data-moves]");

const allowed = () =>
  typeof Element.prototype.animate === "function" &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
  Moves the rows of a conversation to where a change put them. The layout has its final form from
  the start: a row only looks as if it was elsewhere. `rowsIn` gives the rows that touch a part of
  the screen, from `top` to `bottom`.
*/
export function createMotion(
  rowsIn: (column: HTMLElement, top: number, bottom: number) => Iterable<Element>,
) {
  const moving = new Map<Element, Animation[]>();

  function run(element: Element, frames: Keyframe[]) {
    const animation = element.animate(frames, { duration, easing });
    moving.set(element, [...(moving.get(element) ?? []), animation]);
    animation.onfinish = animation.oncancel = () => {
      const left = moving.get(element)?.filter((other) => other !== animation) ?? [];
      if (left.length > 0) moving.set(element, left);
      else moving.delete(element);
    };
  }

  function stop() {
    for (const animation of [...moving.values()].flat()) animation.cancel();
    moving.clear();
  }

  const shift = (element: Element, by: number) => {
    if (Math.abs(by) >= 1) run(element, [{ translate: `0 ${by}px` }, { translate: "none" }]);
  };

  const uncover = (element: Element, hidden: number) =>
    run(element, [
      { clipPath: `inset(${outside} ${hidden}px)` },
      { clipPath: `inset(${outside} 0px)` },
    ]);

  /** Uncovers a new row while an edge passes it on its way from 0 to `distance`. */
  function reveal(element: Element, start: number, { height }: Box, distance: number) {
    if (start >= distance || height === 0) return;
    const covered = { clipPath: `inset(${outside} ${height}px)` };
    const shown = { clipPath: `inset(${outside} 0px)` };
    const from = Math.max(0, start / distance);
    const to = Math.min(1, (start + height) / distance);
    run(element, [
      { ...covered, offset: 0 },
      { ...covered, offset: from },
      { ...shown, offset: to },
      { ...shown, offset: 1 },
    ]);
  }

  return {
    /** How far a row looks to be from its place now. */
    offsetOf(row: Element): number {
      if (!moving.has(row)) return 0;
      return Number.parseFloat(getComputedStyle(row).translate.split(" ")[1] ?? "0") || 0;
    },

    /** What is on screen before a change, or null when nothing may move. Ends what moves now. */
    before(column: HTMLElement | null, view: DOMRect): Before | null {
      if (!column || !allowed()) return null;
      const boxes = new Map<Element, Box>();
      for (const row of rowsIn(column, view.top, view.bottom)) {
        boxes.set(row, boxOf(row));
        for (const part of partsOf(row)) boxes.set(part, boxOf(part));
      }
      stop();
      return { children: new Set(column.children), boxes };
    },

    after(column: HTMLElement | null, view: DOMRect, { children, boxes }: Before) {
      if (!column) return;
      const limit = (by: number) => Math.max(-view.height, Math.min(view.height, by));
      const seen = new Set(rowsIn(column, view.top, view.bottom));
      for (const row of boxes.keys())
        if (row.parentElement === column && row.isConnected) seen.add(row);
      const rows = [...seen]
        .map((row) => ({ row, box: boxOf(row), was: boxes.get(row) }))
        .sort((a, b) => a.box.top - b.box.top);
      const moves: Array<() => void> = [];
      let last = 0;
      let added: typeof rows = [];
      const revealAdded = () => {
        const [first] = added;
        const end = added.at(-1);
        if (!first || !end) return;
        const start = first.box.top;
        const distance = Math.min(end.box.top + end.box.height - start, view.height);
        for (const { row, box } of added)
          moves.push(() => reveal(row, box.top - start, box, distance));
        added = [];
      };
      for (const entry of rows) {
        const { row, box, was } = entry;
        if (!children.has(row)) {
          added.push(entry);
          continue;
        }
        revealAdded();
        if (was) last = limit(was.top - box.top);
        const by = last;
        moves.push(() => shift(row, by));
        const grown = was ? box.height - was.height : 0;
        if (grown >= 1) moves.push(() => uncover(row, grown));
        if (was && Math.abs(grown) >= 1)
          for (const part of partsOf(row)) {
            const old = boxes.get(part);
            const now = boxOf(part);
            if (!old) continue;
            const inside = limit(old.top - was.top - (now.top - box.top));
            moves.push(() => shift(part, inside));
            if (now.height - old.height >= 1)
              moves.push(() => uncover(part, now.height - old.height));
          }
      }
      revealAdded();
      for (const move of moves) move();
    },

    /** Lets a sent message rise into its place, and what is above it with it, by `scrolled`. */
    rise(column: HTMLElement | null, view: DOMRect, sent: Element, scrolled: number) {
      if (!column || !allowed()) return;
      stop();
      const by = Math.max(0, Math.min(scrolled, view.height));
      for (const row of rowsIn(column, view.top - by, view.bottom))
        if (row !== sent) shift(row, by);
      run(sent, [
        { translate: `0 ${by + rise}px`, opacity: 0 },
        { translate: "none", opacity: 1 },
      ]);
    },
  };
}
