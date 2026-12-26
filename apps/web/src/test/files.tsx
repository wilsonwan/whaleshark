import { act, fireEvent, screen } from "@testing-library/react";
import { vi } from "vite-plus/test";
import type { GitSource } from "../git";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "./app";
import { openSession } from "./git";
import { project, session } from "./sessions";
import { createMockFilesSource, type SampleFolder } from "../files/mock-source";
import type { FilesSource, FilesListResult, FilesReadResult } from "../files";

export { createMockFilesSource };

export function setup(
  data: SampleFolder = {},
  overrides: Partial<FilesSource> = {},
  git?: GitSource,
) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Show files here" }), session("s2")],
  });
  const mock = { ...createMockFilesSource(data), ...overrides };
  const files = {
    list: vi.fn(mock.list),
    read: vi.fn(mock.read),
    find: vi.fn(mock.find),
    search: vi.fn(mock.search),
    locate: vi.fn(mock.locate),
  };
  const app = renderApp({ source, files, ...(git && { git }) });
  return { ...app, source, files };
}
export async function start(...args: Parameters<typeof setup>) {
  const app = setup(...args);
  await openSession("s1");
  await shortcut("e");
  return app;
}
export const shortcut = async (key: string, shiftKey = true) =>
  act(async () => {
    fireEvent.keyDown(window, { key, ctrlKey: true, shiftKey });
  });
export const tree = () => screen.getByRole("tree", { name: "Files" });
export const item = (name: RegExp | string) => screen.getByRole("treeitem", { name });
export const field = () =>
  screen.getByRole<HTMLInputElement>("searchbox", { name: "Name, or words in a file" });
export const viewer = (name: string) => screen.getByRole("region", { name });
export const click = async (element: Element) =>
  act(async () => {
    fireEvent.click(element);
  });
export const type = (query: string) => fireEvent.change(field(), { target: { value: query } });
export const enter = async () =>
  act(async () => {
    fireEvent.keyDown(field(), { key: "Enter" });
  });
export const focusWindow = async () =>
  act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
export const listing = (
  entries: FilesListResult["entries"],
  change: Partial<FilesListResult> = {},
): FilesListResult => ({
  path: "",
  entries,
  ignored: "marked",
  complete: true,
  truncated: false,
  total: entries.length,
  unlisted: 0,
  ...change,
});
export const page = (text: string, change: Partial<FilesReadResult> = {}): FilesReadResult => ({
  version: "one",
  size: new TextEncoder().encode(text).length,
  content: { kind: "text", text },
  start: 0,
  next: null,
  ...change,
});
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
