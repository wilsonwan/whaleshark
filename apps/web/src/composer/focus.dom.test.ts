import { afterEach, expect, test } from "vite-plus/test";
import { focusComposer, registerComposer, resetComposerFocus } from "./focus";

afterEach(() => {
  resetComposerFocus();
  document.body.replaceChildren();
});

function element<K extends keyof HTMLElementTagNameMap>(tag: K) {
  return document.body.appendChild(document.createElement(tag));
}

test("a composer drawn after focus was asked for takes it when nothing else has", () => {
  const opener = element("button");
  opener.focus();
  focusComposer("a");
  opener.remove();
  const field = element("textarea");
  registerComposer("a", field);
  expect(document.activeElement).toBe(field);
});

test("a composer drawn after focus was asked for takes it from the element that asked", () => {
  const opener = element("button");
  opener.focus();
  focusComposer("a");
  const field = element("textarea");
  registerComposer("a", field);
  expect(document.activeElement).toBe(field);
});

test("a composer drawn late leaves focus where the person has since put it", () => {
  const opener = element("button");
  opener.focus();
  focusComposer("a");
  opener.remove();
  const search = element("input");
  search.focus();
  const field = element("textarea");
  registerComposer("a", field);
  expect(document.activeElement).toBe(search);
  registerComposer("a", null);
  registerComposer("a", field);
  expect(document.activeElement).toBe(search);
});
