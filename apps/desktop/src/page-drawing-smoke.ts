import { app, BaseWindow, nativeImage, type WebContents } from "electron";
import { strict as assert } from "node:assert";
import { once } from "node:events";
import {
  maxPageErrorLength,
  maxPageErrors,
  type VisualCheckParams,
  type VisualCheckResult,
} from "@whaleshark/protocol";
import type { DrawVisual } from "./page-drawing";
import type { SmokeSteps } from "./smoke-timing";

const wide = `<style>.box { width: 500px; height: 100px; background: #00ff00 }</style>
<div class="box"></div><div class="box" style="background:#00ff0080"></div><div style="height:500px"></div>
<script>
  console.error("bad\\nthing");
  throw new Error([innerWidth, matchMedia("(prefers-color-scheme: dark)").matches, getComputedStyle(document.documentElement).getPropertyValue("--accent")].join());
</script>`;

const reach = `<body><script>
  focus();
  moveTo(0, 0);
  resizeTo(800, 800);
  const tries = {
    storage: () => localStorage.length,
    cookie: () => document.cookie = "a=1",
    popup: () => { if (!window.open("about:blank")) throw Error(); },
    worker: () => { const w = new Worker(URL.createObjectURL(new Blob([""]))); throw Error(w); },
    node: () => process.version,
    workers: () => navigator.serviceWorker.controller,
  };
  const reached = Object.keys(tries).filter((name) => { try { tries[name](); return true } catch { return false } });
  if (isSecureContext) reached.push("secure");
  fetch("https://example.test/").then(() => reached.push("network"), () => {}).then(() => {
    document.body.textContent = reached;
    document.body.style.cssText = "width:" + (reached.length ? 900 : 100) + "px;height:70px";
  });
</script>`;

/** Draws pages out of sight with a real renderer: what is seen of them, and what they can reach. */
export async function drawingSmoke(draw: DrawVisual, restyle: () => void, step: SmokeSteps) {
  step("Drawn pages");
  const { signal } = new AbortController();
  const drawings: WebContents[] = [];
  const created = (_event: unknown, contents: WebContents) => drawings.push(contents);
  app.on("web-contents-created", created);
  const windows = BaseWindow.getAllWindows().length;
  const check = (html: string, wanted: Partial<VisualCheckParams> = {}) => {
    step.waitFor(`a drawing of ${html.trim().split("\n", 1)[0]!.slice(0, 80)}`);
    return draw(html, { width: 360, pictureHeight: 0, ...wanted }, signal);
  };
  function drawn(result: VisualCheckResult) {
    assert(result.state === "drawn", "The page was not drawn: " + result.state);
    return result;
  }
  restyle();

  const dark = drawn(await check(wide, { pictureHeight: 500 }));
  assert.deepEqual([dark.height, dark.contentWidth, dark.scheme], [700, 500, "dark"]);
  assert.deepEqual(dark.errors, [
    { text: "bad\nthing", line: 4 },
    { text: "Uncaught Error: 360,true,#102030", line: 5 },
  ]);
  const picture = nativeImage.createFromDataURL("data:image/jpeg;base64," + dark.picture);
  assert.deepEqual(picture.getSize(), { width: 360, height: 500 });
  const pixels = picture.toBitmap();
  const near = (y: number, blue: number, green: number, red: number) =>
    [blue, green, red].every(
      (value, index) => Math.abs(pixels[(y * 360 + 100) * 4 + index]! - value) < 12,
    );
  assert(near(50, 0, 0xff, 0), "The picture does not show the page");
  assert(near(150, 0x18, 0x90, 0x08), "The picture mixes a clear colour wrongly");
  assert(near(300, 0x30, 0x20, 0x10), "The picture does not show the app's background");

  const light = drawn(await check(wide, { scheme: "light", width: 760 }));
  assert.deepEqual([light.scheme, light.contentWidth, light.picture], ["light", 760, null]);
  assert.equal(light.errors[1]!.text, "Uncaught Error: 760,false,#f0e0d0");

  let visible = false;
  const watching = setInterval(() => {
    visible ||= BaseWindow.getAllWindows().some((window) => window.isVisible());
  }, 20);
  const kept = drawn(await check(reach));
  clearInterval(watching);
  assert(!visible, "A drawn page showed itself");
  assert.deepEqual([kept.height, kept.contentWidth], [70, 360], "A drawn page reached too much");
  const loud = drawn(
    await check("<script>for (let i = 0; i < 8; i++) console.error('x'.repeat(999))</script>"),
  );
  assert.deepEqual(
    [loud.errors.length, loud.moreErrors, loud.errors[0]!.text.length],
    [maxPageErrors, 8 - maxPageErrors, maxPageErrorLength],
  );
  const leaving = await check("<script>location.href='https://example.test/'</script>");
  assert.equal(leaving.state, "blocked");
  const hanging = await check("<script>for(;;);</script>");
  assert.equal(hanging.state, "unresponsive");

  step("End of drawn pages");
  app.off("web-contents-created", created);
  const running = drawings.filter((contents) => !contents.isDestroyed());
  step.waitFor("the drawn pages to be destroyed");
  await Promise.all(running.map((contents) => once(contents, "destroyed")));
  assert.equal(BaseWindow.getAllWindows().length, windows, "A drawn page left its window");
}
