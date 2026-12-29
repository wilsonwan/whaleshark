import { act, fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { SavedSettingValue } from "@whaleshark/protocol";
import { showView } from "../history";
import { writeSavedSetting } from "../saved-settings";
import { failed, ok, type Outcome } from "../sessions";
import { deferred } from "../test/agents";
import { createMockSource, renderApp } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { actionButton, forgeColumn, showEverythingInForge } from "../test/forge";
import { project, session } from "../test/sessions";
import { headerHeight, lineHeight, stackLayout } from "../test/stacked-layout";
import { filesReadAtOnce } from "./Files";
import { createMockForgeSource } from "./mock-source";
import type { Reply } from "./source";

type Diff = Outcome<Reply<"fileDiff">>;

beforeEach(useFastClock);
beforeEach(showEverythingInForge);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const pathOf = (index: number) => `src/part${String(index).padStart(3, "0")}.ts`;

const diffOf = (path: string, lines = 1): Diff =>
  ok({
    shown: true,
    added: lines,
    removed: 0,
    diff: {
      path,
      change: "modified",
      binary: false,
      linesOmitted: 0,
      hunks: [
        {
          oldStart: 1,
          newStart: 1,
          lines: Array.from({ length: lines }, (_, line) => ({
            kind: "added" as const,
            text: line ? `${line} in ${path}` : `in ${path}`,
          })),
        },
      ],
    },
  });

/** Says which elements are in view, as a browser would. */
function stubView() {
  const watched = new Map<Element, (near: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      #tell: (target: Element, near: boolean) => void;
      #targets: Element[] = [];
      constructor(callback: IntersectionObserverCallback) {
        this.#tell = (target, near) =>
          callback(
            [{ isIntersecting: near, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe(target: Element) {
        this.#targets.push(target);
        watched.set(target, (near) => this.#tell(target, near));
      }
      disconnect() {
        for (const target of this.#targets) watched.delete(target);
      }
    },
  );
  return (indexes: readonly number[], near: boolean) =>
    act(async () => {
      const names = new Set(indexes.map(pathOf));
      for (const [target, tell] of watched)
        if (names.has(target.closest("li")?.querySelector("button")?.ariaLabel ?? "")) tell(near);
      await Promise.resolve();
    });
}

async function openFiles(count: number, start?: SavedSettingValue<"changes.start">, additions = 1) {
  if (start) writeSavedSetting("changes.start", start);
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const forge = createMockForgeSource("p1", "s");
  source.forge = () => forge;
  vi.spyOn(forge, "changedFiles").mockResolvedValue(
    ok({
      items: Array.from({ length: count }, (_, index) => ({
        path: pathOf(index),
        change: "modified" as const,
        additions,
        deletions: 0,
        binary: false,
      })),
      next: null,
      unreadable: 0,
      filesCapped: false,
    }),
  );
  const held: { path: string; answer: (diff: Diff) => Promise<void> }[] = [];
  const read = vi.spyOn(forge, "fileDiff").mockImplementation(({ path }) => {
    const reply = deferred<Diff>();
    held.push({
      path,
      answer: (diff) =>
        act(async () => {
          held.splice(
            held.findIndex((one) => one.path === path),
            1,
          );
          reply.resolve(diff);
          await reply.promise;
        }),
    });
    return reply.promise;
  });
  renderApp({ source });
  await act(async () => {
    showView({ kind: "forge", project: "p1", machine: "local", tab: "pullRequests", item: "100" });
  });
  await press(within(forgeColumn()).getByRole("tab", { name: "Files" }));
  const asked = () => read.mock.calls.map(([{ path }]) => path);
  const waiting = () => held.map(({ path }) => path);
  const answerAll = async () => {
    while (held.length) await held[0]!.answer(diffOf(held[0]!.path));
  };
  const header = (index: number) => actionButton(forgeColumn(), pathOf(index));
  const opened = () =>
    [...forgeColumn().querySelectorAll("li > div > button")].flatMap((button, index) =>
      button.ariaExpanded === "true" ? [index] : [],
    );
  const tick = (index: number) =>
    press(within(forgeColumn()).getByRole("checkbox", { name: "Reviewed " + pathOf(index) }));
  return { asked, waiting, held, answerAll, header, opened, tick };
}

const press = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
    await Promise.resolve();
  });

const text = () => forgeColumn().textContent;

test.each([
  ["auto", []],
  ["open", [0, 1, 2]],
  ["folded", []],
] as const)("with %s, the files of a pull request start with %j open", async (start, expected) => {
  const { opened, asked } = await openFiles(3, start);
  expect(opened()).toEqual(expected);
  expect(asked()).toHaveLength(expected.length);
});

test("a reviewed file starts folded, by hand counts more, and the others follow the setting", async () => {
  const { opened, tick, header } = await openFiles(4, "open");
  await tick(0);
  expect(opened()).toEqual([1, 2, 3]);
  await press(header(1));
  await press(header(0));
  expect(opened()).toEqual([0, 2, 3]);
  act(() => writeSavedSetting("changes.start", "auto"));
  expect(opened()).toEqual([0]);
  act(() => writeSavedSetting("changes.start", "open"));
  expect(opened()).toEqual([0, 2, 3]);
});

test("of 200 open files only those near the view are read, four at a time, and each once", async () => {
  const view = stubView();
  const { opened, asked, waiting, held, answerAll } = await openFiles(200, "open");
  expect(opened()).toHaveLength(200);
  expect(asked()).toEqual([]);

  await view([0, 1, 2, 3, 4, 5], true);
  expect(waiting()).toEqual([0, 1, 2, 3].map(pathOf));
  expect(waiting()).toHaveLength(filesReadAtOnce);
  await held[0]!.answer(diffOf(pathOf(0)));
  expect(waiting()).toEqual([1, 2, 3, 4].map(pathOf));

  await view([0, 1, 2, 3, 4, 5], false);
  await view([100, 101], true);
  await answerAll();
  expect(asked()).toEqual([0, 1, 2, 3, 4, 100, 101].map(pathOf));
  expect(text()).toContain(`in ${pathOf(4)}`);

  await view([100, 101], false);
  await view([0, 5], true);
  await answerAll();
  expect(asked()).toEqual([0, 1, 2, 3, 4, 100, 101, 5].map(pathOf));
  expect(text()).toContain(`in ${pathOf(0)}`);
});

test("a diff that cannot be read says so in its place and can be tried again, and the others go on", async () => {
  const { held, waiting, answerAll, header } = await openFiles(6, "open");
  await held[0]!.answer(failed("Limited", "forge_rate_limited"));
  expect(waiting()).toEqual([1, 2, 3, 4].map(pathOf));
  await answerAll();
  for (const index of [1, 2, 3, 4, 5]) expect(text()).toContain(`in ${pathOf(index)}`);
  const item = header(0).closest("li")!;
  expect(item.textContent).toContain("Limited");
  await press(within(item).getByRole("button", { name: "Try again" }));
  await answerAll();
  expect(item.textContent).toContain(`in ${pathOf(0)}`);
});

test("a file opened by hand is read at once, wherever it is", async () => {
  stubView();
  const { asked, header } = await openFiles(3);
  await press(header(2));
  expect(asked()).toEqual([pathOf(2)]);
});

test("while open files are read, a file keeps its start or stays above, and what is read does not move", async () => {
  stubView();
  const view = 900;
  const room = 60 * 16;
  const { held, header } = await openFiles(4, "open", 300);
  expect(held).toHaveLength(0);
  const list = header(0).closest("ul")!;
  const scroller = list.parentElement!;
  scroller.style.overflowY = "auto";
  stackLayout(scroller, view);
  const startOf = (index: number) => header(index).closest("li")!.getBoundingClientRect().top;
  const read = async (index: number) => {
    await press(header(index));
    await press(header(index));
    const place = held.find(({ path }) => path === pathOf(index))!;
    await place.answer(diffOf(pathOf(index), 300));
  };
  scroller.scrollTop = 250;
  await read(0);
  expect(scroller.scrollTop).toBe(250);
  expect(startOf(0)).toBe(-250);

  const drawn = headerHeight + 300 * lineHeight;
  scroller.scrollTop = drawn + headerHeight + room - 100;
  expect(startOf(2)).toBe(100);
  await read(1);
  expect(startOf(2)).toBe(100);

  scroller.scrollTop = 2 * drawn + headerHeight + room + 500;
  expect(startOf(3)).toBe(-500);
  await read(2);
  expect(startOf(3)).toBe(-500);
});
