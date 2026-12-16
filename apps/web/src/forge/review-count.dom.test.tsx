import { act, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import { reuseAnswersMs } from "./all-reads";
import { reviewCountEveryMs } from "./review-count";
import type { ForgeSource } from "./source";
import { folder } from "../sessions/mock-folders";
import { failed } from "../sessions/project-actions";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const entry = () => screen.getByRole("button", { name: "Forge" });

function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const source = createMockSource({
    projects: [project("p1"), project("p2")],
    sessions: [],
    folders: { home: "/home/u", root: folder({ home: folder({ u: folder({ p3: folder() }) }) }) },
  });
  const online = source.getConnection();
  let connection = online;
  const listeners = new Set<() => void>();
  source.getConnection = () => connection;
  source.subscribeConnection = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const setOnline = (value: boolean) => {
    connection = value
      ? online
      : {
          source: "server",
          state: { state: "no-machine", machine: null, socket: "" },
          machine: null,
          live: false,
          tooOld: false,
        };
    for (const listener of listeners) listener();
  };
  const forges = new Map<string, ForgeSource>();
  const reads = vi.fn<(id: string) => void>();
  const failing = new Set<string>();
  source.forge = (id) => {
    if (!forges.has(id)) forges.set(id, createMockForgeSource(id));
    const forge = forges.get(id)!;
    return {
      ...forge,
      pullRequests: (p) => {
        reads(id);
        return failing.has(id)
          ? Promise.resolve(failed("GitHub did not answer.", "forge_failed"))
          : forge.pullRequests(p);
      },
    };
  };
  renderApp({ source });
  return { reads, source, setOnline, failing };
}
let hidden = false;
function setHidden(value: boolean) {
  hidden = value;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  document.dispatchEvent(new Event("visibilitychange"));
}

test("the Forge entry counts pull requests waiting for my review and reads seldom", async () => {
  const { reads } = setup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(entry().getAttribute("aria-description")).toBe("72 pull requests wait for your review");
  expect(reads.mock.calls).toEqual([["p1"], ["p2"]]);
  await act(async () =>
    showView({ kind: "forge", project: "", machine: "", tab: "pullRequests", all: "chosen" }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => setHidden(true));
  await act(() => vi.advanceTimersByTimeAsync(reviewCountEveryMs * 3));
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => setHidden(false));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads).toHaveBeenCalledTimes(4);
});

test("the count follows added projects and is not shown while offline", async () => {
  const { reads, source, setOnline } = setup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  const before = entry().getAttribute("aria-description");
  const added = await act(() => source.addProject("~/p3"));
  expect(added.ok).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads.mock.calls.map(([id]) => id)).toContain(added.ok && added.value.id);
  expect(entry().getAttribute("aria-description")).not.toBe(before);
  act(() => setOnline(false));
  expect(entry().getAttribute("aria-description")).toBeNull();
});

test("a failed project read keeps the last whole count", async () => {
  const { failing } = setup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(entry().getAttribute("aria-description")).toBe("72 pull requests wait for your review");
  failing.add("p2");
  await act(() => vi.advanceTimersByTimeAsync(reviewCountEveryMs));
  expect(entry().getAttribute("aria-description")).toBe("72 pull requests wait for your review");
});

test("a count for other projects is not kept when a read for the new projects fails", async () => {
  const { failing, source } = setup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(entry().getAttribute("aria-description")).toBe("72 pull requests wait for your review");
  failing.add("p1");
  failing.add("p2");
  await act(() => vi.advanceTimersByTimeAsync(reuseAnswersMs));
  const added = await act(() => source.addProject("~/p3"));
  expect(added.ok).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(entry().getAttribute("aria-description")).toBe("36 pull requests wait for your review");
});
