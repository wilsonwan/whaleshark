import { websiteAddress } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { resolveAddress } from "./web-address";

test.each([
  "site:github.com electron",
  "2.5 inches in cm",
  "1.5 cups to grams",
  "3.12 python release notes",
  "16:9 monitor sizes",
  "12:30 pst to cet",
  "next.js: how to",
  "node:fs readFile",
  "what does \\n mean",
  "Failed to fetch https://api.example.com/x",
  "node.js streams",
  "asp.net core routing",
  "TypeError: x is not a function",
  "error: cannot find module",
  "std::vector push_back",
  "@media query css",
  "/usr/bin env usage",
])("searches for technical words in %j", (words) => {
  expect(resolveAddress(words, "duckduckgo", "")).toEqual({
    url: "https://duckduckgo.com/?q=" + encodeURIComponent(words),
  });
});

test.each([
  "https://bad host",
  "ftp://host.example.com directory",
  "custom://example.com file",
  "192.168.0.1 private address",
  "example.com:bad port",
  "Failed to fetch https://user:pass@example.com/x",
  "Failed to fetch https://example.com:99999/x",
  "javascript: alert(1)",
  "mailto:user@example.com hello",
  "//example.com/a b",
  "localhost:bad port",
  "example.com:65536 page",
  "user:password@example.com path",
  "127.0.0.1/private page",
  "example.com/path with spaces",
])("does not search for a rejected address in %j", (text) => {
  expect(resolveAddress(text, "duckduckgo", "")).toBeUndefined();
});

test.each([
  "https://t.example.com/p?x=100%&y=1",
  "https://t.example.com/p?x=a\\b",
  "https://a_b.example.com/x.js",
])("allows %j as a public page and resource", (url) => {
  expect(websiteAddress(url, true)?.href).toBe(url);
  expect(resolveAddress(url, "duckduckgo", "")).toEqual({ url });
});

test.each([
  "https://user@example.com/",
  "https://example.com\\@localhost/",
  "https://%65xample.com/",
  "https://127.0.0.1/?x=100%",
  "https://private_name.local/",
])("keeps the host restrictions for %j", (url) => {
  expect(websiteAddress(url, true)).toBeUndefined();
  expect(resolveAddress(url, "duckduckgo", "")).toBeUndefined();
});
