import { expect, test, vi } from "vite-plus/test";

vi.mock("electron", () => ({}));
const { isLocalRequest } = await import("./smoke");

test("only the app's own files count as local requests", () => {
  expect(isLocalRequest("file:///app/web/dist/assets/geist-latin-wght-normal.woff2")).toBe(true);
  expect(isLocalRequest("devtools://devtools/bundled/inspector.html")).toBe(true);
  expect(isLocalRequest("https://fonts.gstatic.com/s/geist.woff2")).toBe(false);
  expect(isLocalRequest("http://127.0.0.1:5173/")).toBe(false);
  expect(isLocalRequest("data:font/woff2;base64,AAAA")).toBe(false);
});
