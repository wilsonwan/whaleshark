import { expect, test } from "vite-plus/test";
import type { View } from "./desktop";
import { BrowserMark, ownTitle, type Annotation } from "./page-note";

const view = (title: string, address: string) => ({ title, address }) as View;

test("a page without a title does not put its address or query into the note", () => {
  const address = "http://127.0.0.1:45415/reset?token=abc123";
  for (const title of ["127.0.0.1:45415/reset?token=abc123", address, " 127.0.0.1:45415/reset "])
    expect(ownTitle(title, address)).toBe("");
  expect(ownTitle("Reset your password", address)).toBe("Reset your password");
  expect(ownTitle("", address)).toBe("");
  const note = new BrowserMark(view("127.0.0.1:45415/reset?token=abc123", address), "frame").note();
  expect(note).toContain('"url":"http://127.0.0.1:45415/reset"');
  expect(note).toContain('"title":""');
  expect(note).not.toContain("abc123");
});

test("undo on a saved picture removes the stroke and keeps the latest style changes", () => {
  const mark = new BrowserMark(view("Shop", "http://localhost:5173/"), "frame");
  const button = { id: 1, changes: [] } as unknown as Extract<
    Annotation,
    { element: unknown }
  >["element"];
  const styled = {
    ...button,
    changes: [{ property: "font-size" as const, old: "16px", new: "40px" }],
  };
  mark.edit(() => [{ element: button }]);
  mark.edit((marks) => [...marks, { drawing: [{ x: 1, y: 1, width: 0, height: 0 }] }]);
  // A style edit while the page was live updates the marks without a new step to undo.
  mark.marks = [{ element: styled }, mark.marks[1]!];
  mark.edit(() => mark.history.at(-1), true);
  expect(mark.marks).toEqual([{ element: styled }]);
  expect(mark.note()).toContain("40px");
});
