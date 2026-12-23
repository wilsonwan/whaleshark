import { expect, test } from "vite-plus/test";
import { activeFilters, withoutFilters } from "./active-filters";

const texts = (tab: Parameters<typeof activeFilters>[0], fields: Record<string, string>) =>
  activeFilters(tab, fields).map(({ text }) => text);

test("a chosen Show is one filter, and the open items in any order are none", () => {
  expect(texts("pullRequests", { state: "open", sort: "created", query: "x" })).toEqual([]);
  expect(texts("pullRequests", { state: "open", review: "requested-from-me" })).toEqual([
    "Needs my review",
  ]);
  expect(
    texts("issues", { state: "closed", author: "@me", assignee: "bob", label2: "bug" }),
  ).toEqual(["State: closed", "Author: me", "Assignee: bob", "Label: bug"]);
  expect(texts("runs", { status: "failed", branch: "" })).toEqual(["Status: failed"]);
});

test("a cleared filter leaves the others, and clearing all keeps the search and the order", () => {
  const fields = { state: "closed", sort: "created", query: "x", assignee: "@me" };
  const [show, state] = activeFilters("issues", fields);
  expect(show!.without).toEqual({ state: "closed", sort: "created", query: "x" });
  expect(state!.without).toEqual({ ...fields, state: "open" });
  expect(withoutFilters("issues", fields)).toEqual({ state: "open", sort: "created", query: "x" });
  expect(withoutFilters("runs", { status: "failed" })).toEqual({});
});
