import { format } from "node:util";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { checkPageFocus, reportPageFailure } from "./page-smoke-checks";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const page = { executeJavaScript: async (code: string) => window.eval(code) };

test("the page can take focus after the request or already have it", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const check = checkPageFocus(page);
  expect(focused).toHaveBeenCalled();
  window.dispatchEvent(new Event("focus"));
  focused.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  await check;
  await checkPageFocus(page);
});

test("missing page focus fails with the condition that timed out", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const failed = expect(checkPageFocus(page)).rejects.toThrow("Timed out waiting for page focus");
  await vi.runAllTimersAsync();
  await failed;
});

test("the page step prints the original assertion and its stack if focus is lost", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValueOnce(true).mockReturnValue(false);
  const output = vi.spyOn(console, "error").mockImplementation(() => {});
  await checkPageFocus(page).catch(reportPageFailure);
  expect(output).toHaveBeenCalledOnce();
  const log = format(...output.mock.calls[0]!);
  expect(log).toContain("Agent page checks failed");
  expect(log).toContain("The page lost focus before keyboard input");
  expect(log).toContain("at checkPageFocus");
});
