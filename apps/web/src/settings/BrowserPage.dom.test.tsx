import { act, fireEvent, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { resolveAddress, validTemplate } from "../browser/web-address";
import { readDesktop } from "../desktop/desktop";
import { readSavedSetting, resetSavedSettings } from "../saved-settings";
import { openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { findSettings } from "./search";

test("choose, edit and reset a search engine on this desktop alone", async () => {
  const desktop = readDesktop({
    platform: "linux",
    websites: true,
    browser: { request: () => {}, onView: () => {}, onChange: () => {} },
  });
  const { user } = renderApp({ desktop });
  act(() => openSettings("browser"));
  const engine = await screen.findByRole("combobox", { name: "Search engine" });
  expect(engine.textContent).toContain("DuckDuckGo");
  expect(findSettings("search engine", "linux")).toContainEqual(
    expect.objectContaining({ page: "browser" }),
  );
  expect(findSettings("search engine", undefined).some((item) => item.page === "browser")).toBe(
    false,
  );
  await user.click(engine);
  for (const name of ["Google", "Brave Search", "Bing", "Kagi", "Ecosia", "Custom"])
    expect(screen.getByRole("option", { name })).toBeTruthy();
  await user.click(screen.getByRole("option", { name: "Google" }));
  expect(readSavedSetting("browser.searchEngine")).toBe("google");
  await user.click(screen.getByRole("combobox", { name: "Search engine" }));
  await user.click(await screen.findByRole("option", { name: "Custom" }));
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Search address" });
  expect(screen.getByText(/DuckDuckGo is being used/)).toBeTruthy();
  fireEvent.change(field, { target: { value: "https://example.test/" } });
  expect(field.value).toBe("https://example.test/");
  expect(field.getAttribute("aria-invalid")).toBe("true");
  const template = "https://example.test/search?q=%s&sort=all";
  fireEvent.change(field, { target: { value: template } });
  expect(screen.queryByText(/DuckDuckGo is being used/)).toBeNull();
  act(() => resetSavedSettings());
  expect(readSavedSetting("browser.searchEngine")).toBe("custom");
  expect(readSavedSetting("browser.searchUrl")).toBe(template);
  for (const name of ["browser.searchUrl", "browser.searchEngine"]) {
    expect(localStorage.getItem("whaleshark." + name)).toBeTruthy();
    expect(localStorage.getItem("whaleshark.setting." + name)).toBeNull();
  }
  await user.click(screen.getByRole("button", { name: "Reset" }));
  expect(readSavedSetting("browser.searchEngine")).toBe("duckduckgo");
  expect(screen.queryByRole("textbox", { name: "Search address" })).toBeNull();
});

test("a custom endpoint gets one encoded query and can be a development server", () => {
  expect(
    resolveAddress("two words & #1 + 🌱", "custom", "https://example.test/?q=%s&all=1"),
  ).toEqual({ url: "https://example.test/?q=two%20words%20%26%20%231%20%2B%20%F0%9F%8C%B1&all=1" });
  expect(resolveAddress("two words", "custom", "http://[::1]:9000/?q=%s")).toEqual({
    text: "http://[::1]:9000/?q=two%20words",
  });
  expect(resolveAddress("two words", "kagi", "")).toEqual({
    url: "https://kagi.com/search?q=two%20words",
  });
  expect(resolveAddress("a".repeat(2048), "google", "")).toBeUndefined();
});

test.each([
  "",
  "/find/%s",
  "http://u:p@example.test/?q=%s",
  "https://%s.example.test/",
  "file:///search/%s",
  "https://example.test/",
  "https://example.test/%s?q=%s",
  "http://localhost:65536/%s",
  "https://example.test/%s" + "a".repeat(512),
])("rejects %j and falls back to the default", (template) => {
  expect(validTemplate(template)).toBe(false);
  expect(resolveAddress("red apple", "custom", template)).toEqual({
    url: "https://duckduckgo.com/?q=red%20apple",
  });
});
