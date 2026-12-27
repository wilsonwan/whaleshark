import { expect, test, vi } from "vite-plus/test";
import { externalLinkOpener, windowOpenHandler } from "./links";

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

test.each([0, 1])("offers to copy a failed link and respects button %i", async (response) => {
  const url = "mailto:someone@example.com";
  const openExternal = vi.fn(() => Promise.reject(new Error("no mail app")));
  const show = vi.fn(async () => ({ response }));
  const copy = vi.fn(async () => {});
  const open = externalLinkOpener(openExternal, show, copy);
  expect(windowOpenHandler(open)({ url })).toEqual({ action: "deny" });
  await Promise.resolve();
  expect(show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      message: "Could not open this link.",
      detail: url,
      buttons: ["Close", "Copy address"],
      cancelId: 0,
    }),
  );
  await Promise.resolve();
  if (response === 1) expect(copy).toHaveBeenCalledExactlyOnceWith(url);
  else expect(copy).not.toHaveBeenCalled();
});
