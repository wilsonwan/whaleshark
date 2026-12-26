import { describe, expect, test } from "vite-plus/test";
import {
  currentView,
  historyLimit,
  initialHistory,
  seenView,
  workingView,
  withBack,
  withoutMissing,
  withoutStart,
  withView,
  type View,
  type ViewHistory,
} from "./history";

const fresh: View = { kind: "new" };
const open = (id: string): View => ({ kind: "session", id });

function through(...views: View[]): ViewHistory {
  return views.reduce(withView, initialHistory);
}

describe("history of views", () => {
  test("settings keeps the workspace and its computer through Getting started and Back", () => {
    const view = { kind: "schedules", machine: "other" } as const;
    const history = through(
      view,
      { kind: "start" },
      { kind: "settings" },
      { kind: "settings" },
      open("b"),
    );
    const back = withBack(history);
    expect(seenView(back)).toEqual({ kind: "settings" });
    expect(workingView(back)).toEqual(view);
    expect(currentView(withBack(back))).toEqual({ kind: "start" });
  });

  test("holds at most 50 views, dropping the oldest", () => {
    const ids = Array.from({ length: 60 }, (_, index) => String(index));
    const history = through(...ids.map(open));
    expect(history.views).toHaveLength(historyLimit);
    expect(history.views[0]).toEqual(open("10"));
    expect(currentView(history)).toEqual(open("59"));
  });

  test("views of removed sessions are dropped, and back and forward skip them", () => {
    const history = withBack(
      withBack(through(open("a"), open("gone"), open("b"), open("gone"), open("c"))),
    );
    const kept = withoutMissing(history, (id) => id !== "gone");
    expect(kept).toEqual({ views: [fresh, open("a"), open("b"), open("c")], index: 2 });
    expect(currentView(withBack(kept))).toEqual(open("a"));
  });

  test("Getting started lies over the view before it, and closing it leaves no way back to it", () => {
    const start: View = { kind: "start" };
    const history = through(open("a"), start);
    expect(currentView(history)).toEqual(start);
    expect(seenView(history)).toEqual(open("a"));
    expect(withoutStart(history)).toEqual({ views: [fresh, open("a")], index: 1 });
    expect(withoutStart(through(open("a")))).toEqual(through(open("a")));
    expect(withoutStart({ views: [start], index: 0 })).toEqual({ views: [fresh], index: 0 });
  });
});
test("forge history distinguishes the requested job, repository, originating session and URL", () => {
  const run = {
    kind: "forge",
    machine: "local",
    project: "p",
    tab: "runs",
    item: "9",
    job: "2",
    repository: "a/b",
  } as const;
  const pull = {
    ...run,
    tab: "pullRequests",
    job: undefined,
    origin: { session: "s", url: "https://github.com/a/b/pull/9" },
  } as const;
  for (const change of [{ job: "3" }, { repository: "b/a" }])
    expect(through(run, { ...run, ...change }).index).toBe(2);
  for (const change of [{ session: "other" }, { url: null }])
    expect(through(pull, { ...pull, origin: { ...pull.origin, ...change } }).index).toBe(2);
  expect(through(pull, { ...pull, origin: { ...pull.origin } }).index).toBe(1);
});
