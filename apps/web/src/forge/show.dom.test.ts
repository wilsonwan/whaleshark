import { expect, test } from "vite-plus/test";
import { defaultFields, rememberShow, showOf, showsFor, withShow } from "./show";

test("pull requests start on Needs my review and issues on Assigned to me", () => {
  expect(defaultFields("pullRequests")).toEqual({
    state: "open",
    sort: "updated",
    review: "requested-from-me",
  });
  expect(defaultFields("issues")).toEqual({ state: "open", sort: "updated", assignee: "@me" });
  expect(defaultFields("runs")).toEqual({});
  expect(showsFor("issues")).not.toContain("needs-review");
  expect(showsFor("runs")).toEqual([]);
});

test("the Show choice is kept per tab and replaces the people filters", () => {
  rememberShow("pullRequests", "mine");
  rememberShow("issues", "needs-review");
  expect(defaultFields("pullRequests")).toMatchObject({ author: "@me" });
  expect(defaultFields("issues")).toMatchObject({ assignee: "@me" });
  const fields = withShow({ state: "open", author: "someone", review: "approved" }, "assigned");
  expect(fields).toEqual({ state: "open", assignee: "@me" });
  expect(showOf(fields)).toBe("assigned");
  expect(showOf({ state: "open" })).toBe("everything");
  expect(showOf({ author: "someone" })).toBeUndefined();
  expect(showOf({ author: "@me", assignee: "@me" })).toBeUndefined();
});
