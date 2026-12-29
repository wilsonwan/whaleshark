import { expect, test } from "vite-plus/test";
import { hostilePage, pressed, withPage } from "./closed-page-smoke";

const address = "http://127.0.0.1:1234";

test("the page of the smoke check has every way out once, and a place to press for each link", () => {
  const page = new DOMParser().parseFromString(hostilePage(address, "file:///app"), "text/html");
  expect(page.querySelectorAll("a, button")).toHaveLength(pressed.length);
  expect(page.querySelector("a")!.getAttribute("href")).toBe("#part");
  expect(page.getElementById("part")).not.toBeNull();
  for (const way of ["base", "meta[http-equiv]", "link", "script", "iframe", "object", "embed"])
    expect(page.querySelector(way), way).not.toBeNull();
  expect(page.querySelector("img")!.getAttribute("onerror")).toContain(
    `fetch('${address}/script')`,
  );
});

test("another page takes the place of the one in the app's frame, as it is", () => {
  const frame = `<iframe srcdoc="start<html><body>a</body></html>"></iframe>`;
  const page = `<a href="$&">x & y</a>`;
  const holder = new DOMParser().parseFromString(withPage(frame, page), "text/html");
  expect(holder.querySelector("iframe")!.getAttribute("srcdoc")).toBe(`start${page}`);
  expect(() => withPage("<p>", page)).toThrow("holds no page");
});
