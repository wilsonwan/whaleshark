import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createMotion } from "./motion";

const animate = vi.fn<(this: Element, frames: Keyframe[]) => Animation>();
const heights = new Map<Element, number>();
const view = new DOMRect(0, 0, 500, 400);
const motion = () => createMotion((column) => [...column.children]);
let reduced = false;

beforeEach(() => {
  reduced = false;
  animate.mockReset();
  animate.mockImplementation(() => ({ cancel: () => {} }) as Animation);
  Element.prototype.animate = animate as unknown as Element["animate"];
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    let top = 0;
    for (let row = this.previousElementSibling; row; row = row.previousElementSibling)
      top += heights.get(row) ?? 0;
    return new DOMRect(0, top, 500, heights.get(this) ?? 0);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "animate");
  heights.clear();
  document.body.replaceChildren();
});

function row(name: string, height: number) {
  const element = document.createElement("div");
  element.id = name;
  heights.set(element, height);
  return element;
}

function column(...rows: Element[]) {
  const element = document.createElement("div");
  element.append(...rows);
  document.body.append(element);
  return element;
}

const moves = () =>
  animate.mock.contexts.map((element, index) => {
    const [first] = animate.mock.calls[index]![0];
    return [element.id, first!.translate ?? first!.clipPath];
  });

test("opening leaves what is above in place, moves what is below down from where it was, and uncovers the new rows", () => {
  const above = row("above", 30);
  const below = row("below", 50);
  const rows = column(above, below);
  const moving = motion();
  const before = moving.before(rows, view)!;
  above.after(row("step", 40));
  moving.after(rows, view, before);
  expect(moves()).toEqual([
    ["step", "inset(-8px -100vw 40px)"],
    ["below", "0 -40px"],
  ]);
});

test("a row that grows is uncovered, and closing moves what is below up", () => {
  const grows = row("grows", 30);
  const below = row("below", 50);
  const rows = column(grows, below);
  const moving = motion();
  let before = moving.before(rows, view)!;
  heights.set(grows, 90);
  moving.after(rows, view, before);
  expect(moves()).toEqual([
    ["grows", "inset(-8px -100vw 60px)"],
    ["below", "0 -60px"],
  ]);
  animate.mockClear();
  before = moving.before(rows, view)!;
  heights.set(grows, 30);
  moving.after(rows, view, before);
  expect(moves()).toEqual([["below", "0 60px"]]);
});

test("a sent message rises with what makes room for it, and with reduced motion nothing moves", () => {
  const above = row("above", 30);
  const sent = row("sent", 50);
  const rows = column(above, sent);
  motion().rise(rows, view, sent, 60);
  expect(moves()).toEqual([
    ["above", "0 60px"],
    ["sent", "0 76px"],
  ]);
  animate.mockClear();
  reduced = true;
  motion().rise(rows, view, sent, 60);
  expect(motion().before(rows, view)).toBeNull();
  expect(animate).not.toHaveBeenCalled();
});
