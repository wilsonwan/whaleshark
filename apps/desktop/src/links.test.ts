import { expect, test, vi } from "vite-plus/test";
import { windowOpenHandler } from "./links";

test.each(["https://example.com/a?b=c", "http://example.com/", "mailto:someone@example.com"])(
  "opens %s in the system browser and denies the new window",
  (url) => {
    const openExternal = vi.fn(async () => {});
    expect(windowOpenHandler(openExternal)({ url })).toEqual({ action: "deny" });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
  },
);

test.each([
  "javascript:alert(1)",
  "file:///etc/passwd",
  "data:text/html,hi",
  "ftp://example.com/",
  "relative/path",
  "",
])("does not open %j, and denies the new window", (url) => {
  const openExternal = vi.fn(async () => {});
  expect(windowOpenHandler(openExternal)({ url })).toEqual({ action: "deny" });
  expect(openExternal).not.toHaveBeenCalled();
});

test("a failure to open is ignored", async () => {
  const openExternal = vi.fn(() => Promise.reject(new Error("no browser")));
  expect(windowOpenHandler(openExternal)({ url: "https://example.com/" })).toEqual({
    action: "deny",
  });
  await Promise.resolve();
});
