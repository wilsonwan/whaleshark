import { beforeEach, expect, test } from "vite-plus/test";
import { markNotesRead, notesUnread } from "./notes";

beforeEach(() => localStorage.clear());

test("a first install has nothing new, an update does until its notes are read", () => {
  expect(notesUnread("1.0.0")).toBe(false);
  expect(notesUnread("1.1.0")).toBe(true);
  markNotesRead("1.1.0");
  expect(notesUnread("1.1.0")).toBe(false);
  expect(notesUnread(undefined)).toBe(false);
});
