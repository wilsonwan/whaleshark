import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vite-plus/test";
import { App } from "./App";

test("renders the product name and an initially unpressed toggle", () => {
  const html = renderToStaticMarkup(<App />);
  expect(html).toContain(">Whaleshark</h1>");
  expect(html).toContain('aria-pressed="false"');
});
