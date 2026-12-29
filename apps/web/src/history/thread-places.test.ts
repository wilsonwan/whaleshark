import { describe, expect, test } from "vite-plus/test";
import {
  currentView,
  initialHistory,
  type MissionPlace,
  samePage,
  sameView,
  type View,
  type ViewHistory,
  withBack,
  withForward,
  withoutGoneThread,
  withoutMissing,
  withoutThread,
  withThread,
  withView,
} from "./history";

const list = { kind: "mission", machine: "local", id: "garden" } as const;
const thread = (id: string): MissionPlace => ({ ...list, thread: id });
const other = { ...list, id: "shop" } as const;
const page: View = { kind: "session", id: "a" };

const through = (...views: View[]) => views.reduce(withView, initialHistory);
const back = (history: ViewHistory, times: number) =>
  Array.from({ length: times }).reduce<ViewHistory>(withBack, history);

test("two threads of a project are different views of the same page", () => {
  expect(sameView(thread("a"), thread("a"))).toBe(true);
  expect(sameView(thread("a"), thread("b"))).toBe(false);
  expect(sameView(thread("a"), list)).toBe(false);
  expect(samePage(thread("a"), thread("b"))).toBe(true);
  expect(samePage(thread("a"), { ...thread("a"), id: "shop" })).toBe(false);
  expect(samePage(thread("a"), { ...thread("a"), machine: "far" })).toBe(false);
  expect(samePage(page, page)).toBe(true);
});

describe("opening a thread", () => {
  test("from the list adds a place", () => {
    const history = withThread(through(page, list), thread("a"));
    expect(currentView(history)).toEqual(thread("a"));
    expect(currentView(back(history, 1))).toEqual(list);
    expect(currentView(back(history, 2))).toEqual(page);
  });

  test("from another thread of the project replaces that, and drops what was forward", () => {
    const opened = withThread(through(page, list), thread("a"));
    const next = withThread(withBack(withView(opened, page)), thread("b"));
    expect(next.views.slice(1)).toEqual([page, list, thread("b")]);
    expect(currentView(back(next, 1))).toEqual(list);
  });

  test.each([
    ["a page", page],
    ["another project", other],
    ["a thread of another project", { ...other, thread: "a" }],
  ])("from %s adds one place", (_name, from) => {
    const history = withThread(through(from), thread("a"));
    expect(currentView(history)).toEqual(thread("a"));
    expect(currentView(back(history, 1))).toEqual(from);
  });

  test("that is open already changes nothing", () => {
    const history = withThread(through(list), thread("a"));
    expect(withThread(history, thread("a"))).toBe(history);
  });
});

describe("leaving a thread", () => {
  test("goes back to the list before it, which stays reachable with Forward", () => {
    const left = withoutThread(withThread(through(page, list), thread("a")));
    expect(currentView(left)).toEqual(list);
    expect(currentView(withForward(left))).toEqual(thread("a"));
    expect(currentView(back(left, 1))).toEqual(page);
  });

  test.each([
    ["a page", page],
    ["another project", other],
  ])("that was opened from %s replaces its place by the list", (_name, from) => {
    const left = withoutThread(withThread(through(from), thread("a")));
    expect(left.views.slice(1)).toEqual([from, list]);
    expect(currentView(left)).toEqual(list);
  });

  test("without an open thread changes nothing", () => {
    for (const view of [list, page]) {
      const history = through(view);
      expect(withoutThread(history)).toBe(history);
    }
  });
});

test("a thread that is gone becomes the list everywhere, without a place twice in a row", () => {
  const history = withView(
    withThread(withView(withThread(through(list), thread("a")), page), thread("a")),
    other,
  );
  const kept = withoutGoneThread(withBack(history), thread("a"));
  expect(kept.views.slice(1)).toEqual([list, page, list, other]);
  expect(currentView(kept)).toEqual(list);
  expect(withoutGoneThread(kept, thread("a"))).toBe(kept);
  expect(withoutGoneThread(history, thread("b"))).toBe(history);
});

test("a removed session leaves the threads beside it", () => {
  const history = withView(withThread(through(list), thread("a")), page);
  const kept = withoutMissing(withBack(history), () => false);
  expect(kept.views.slice(1)).toEqual([list, thread("a")]);
  expect(currentView(kept)).toEqual(thread("a"));
});
