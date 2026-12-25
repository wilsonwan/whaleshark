import { DevicePictures, type DevicePicture } from "@whaleshark/protocol";
import { BrowserWindow, screen, session, webContents } from "electron";
import { strict as assert } from "node:assert";
import { setTimeout } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { isolatedView } from "../page-view";
import type { SmokeSteps } from "../smoke-timing";
import { filmPage } from "./film";

const page = `<!doctype html><body style="font:20px sans-serif"><p id="count"></p><script>
  let count = 0;
  setInterval(() => { document.getElementById("count").textContent = "Order " + count++; }, 50);
</script>`;

/** Films a page that changes, and checks what comes and what stays behind. */
export async function filmSmoke(step: SmokeSteps) {
  step("Browser film");
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const win = new BrowserWindow({
    width: 900,
    height: 700,
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const view = isolatedView(session.fromPartition("film-smoke"));
  const bounds = { x: 0, y: 0, width: 641, height: 480 };
  win.contentView.addChildView(view);
  view.setBounds(bounds);
  await view.webContents.loadURL("data:text/html," + encodeURIComponent(page));
  const before = webContents.getAllWebContents().length;
  const pictures = new DevicePictures();
  const sizes: { width: number; height: number }[] = [];
  const taken: DevicePicture[] = [];
  let failures = 0;
  const { scaleFactor } = screen.getDisplayMatching(win.getBounds());
  const film = filmPage(
    view.webContents,
    { width: bounds.width * scaleFactor, height: bounds.height * scaleFactor },
    {
      send: async (data) => {
        const got = pictures.receive(data);
        if (!got) return;
        if ("width" in got) sizes.push(got);
        else taken.push(got);
      },
    },
    () => failures++,
  );
  step.waitFor("the film to begin");
  await film.began;
  async function more(count: number) {
    const from = taken.length;
    while (taken.length < from + count) {
      assert.equal(failures, 0, "Expected the film to go on");
      collect();
      await setTimeout(50);
    }
  }
  step.waitFor("its first pictures");
  await more(8);
  assert.equal(sizes.length, 1, "Expected one size for the whole film");
  assert(taken[0]?.isFull, "Expected the film to begin with a full picture");
  assert(
    taken.some(({ isImage }) => isImage),
    "Expected an image of the first picture",
  );

  step.waitFor("the film to be held");
  film.hold(true);
  await setTimeout(500);
  const held = taken.length;
  await setTimeout(500);
  assert.equal(taken.length, held, "Expected no picture while the film is held");
  film.hold(false);
  await more(3);

  step.waitFor("the end of the film");
  await film.finish();
  assert.equal(failures, 0, "Expected no failure");
  assert(taken.at(-1)?.isImage, "Expected an image of the last picture");
  while (webContents.getAllWebContents().length > before) await setTimeout(20);
  win.destroy();
}
