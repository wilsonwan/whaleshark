import { strict as assert } from "node:assert";
import type { WebContents } from "electron";

export async function checkPageFocus(wc: Pick<WebContents, "executeJavaScript">) {
  const focused: unknown = await wc.executeJavaScript(`new Promise(done => {
    if (document.hasFocus()) return done(true);
    function finish(focused) {
      clearTimeout(timer);
      removeEventListener("focus", check);
      done(focused);
    }
    function check() {
      if (document.hasFocus()) finish(true);
    }
    const timer = setTimeout(() => finish(false), 10000);
    addEventListener("focus", check);
  })`);
  assert(focused, "Timed out waiting for page focus");
  assert(
    await wc.executeJavaScript("document.hasFocus()"),
    "The page lost focus before keyboard input",
  );
}

export function reportPageFailure(error: unknown) {
  console.error("Agent page checks failed", error);
}
