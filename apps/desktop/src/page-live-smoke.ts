import { BrowserWindow, nativeImage, webContents, type WebContents } from "electron";
import { strict as assert } from "node:assert";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { visualColours, type VisualStyle } from "@whaleshark/protocol";
import { drawingSmoke } from "./page-drawing-smoke";
import { pageChannels } from "./page-channels";
import { pagePartition } from "./page-view";
import { installPages } from "./pages";
import { isRecord } from "./record";
import type { MachineServers } from "./ssh/machines";
import type { SmokeSteps } from "./smoke-timing";

const style = (scheme: "light" | "dark", colour: string): VisualStyle => ({
  scheme,
  colours: Object.fromEntries(
    visualColours.map((name) => [name, colour]),
  ) as VisualStyle["colours"],
  font: "sans-serif",
  mono: "monospace",
  radius: 5,
  textSize: 14,
  lineHeight: 1.5,
  faces: [],
});

const pages: Record<string, string> = {
  plain: `<div id="box" style="height:150px">Text<input id="field" placeholder="Name"></div><script>
    window.born = Math.random();
    window.seen = [getComputedStyle(document.documentElement).getPropertyValue("--accent"), matchMedia("(prefers-color-scheme: dark)").matches];
    window.keys = [];
    addEventListener("keydown", (event) => keys.push(event.key));
  </script>`,
  window: '<body style="min-height:100vh"><div style="height:90px">Text</div></body>',
  leaving:
    "<script>addEventListener('load',()=>setTimeout(()=>{location.href='https://example.test/'},100))</script>",
  hanging: "<script>addEventListener('load',()=>setTimeout(()=>{for(;;);},100))</script>",
};

/** Drives the app's own page code with real views: moves, sizes, colours, keys and failures. */
export async function livePageSmoke(step: SmokeSteps) {
  step("Live pages");
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 700,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      backgroundThrottling: false,
      preload: join(__dirname, "preload.cjs"),
    },
  });
  await win.loadURL("about:blank");
  const shell = win.webContents;
  const ipc = new EventEmitter();
  const answers = new Map<string, (event: never, ...values: unknown[]) => unknown>();
  const connection = { state: "connected", machine: "local", connection: 1 };
  const { clear, draw } = installPages(
    {
      on: (channel, listener) => ipc.on(channel, listener),
      handle: (channel, listener) => answers.set(channel, listener),
    },
    win,
    {
      getState: () => connection,
      request: async (_method: string, { page }: { page: string }) => ({
        machine: "local",
        outcome: "result",
        connection: 1,
        result: {
          html: pages[page],
          page: { id: page, title: page, size: 1, removed: false, createdAt: 0, updatedAt: 0 },
        },
      }),
    } as unknown as MachineServers,
    { list: () => [{ id: "local", active: true }], onChange: () => () => {} },
  );
  const reports: Record<string, unknown>[] = [];
  const news = new EventEmitter();
  shell.send = (_channel: string, report: unknown) => {
    if (isRecord(report)) reports.push(report);
    news.emit("report");
  };
  const send = (action: keyof typeof pageChannels, ...values: unknown[]) =>
    ipc.emit(pageChannels[action], { sender: shell, senderFrame: shell.mainFrame }, ...values);
  const ask = (action: keyof typeof pageChannels, ...values: unknown[]) =>
    answers.get(pageChannels[action])!(
      { sender: shell, senderFrame: shell.mainFrame } as never,
      ...values,
    );
  const run = (code: string): Promise<unknown> => shell.executeJavaScript(code);
  async function report(
    load: number,
    state?: string,
    matches = (_: Record<string, unknown>) => true,
  ) {
    step.waitFor(`the report ${state ?? "of any state"} of page ${load}`);
    for (;;) {
      const found = reports.findIndex(
        (item) =>
          item.load === load && (state === undefined || item.state === state) && matches(item),
      );
      if (found !== -1) return reports.splice(0, found + 1).at(-1)!;
      await new Promise<void>((resolve) => news.once("report", () => resolve()));
    }
  }
  const settled = (web: WebContents, condition: string) => {
    step.waitFor(condition);
    return web.executeJavaScript(`new Promise((done) => {
      const check = () => (${condition}) ? done(true) : setTimeout(check, 20);
      check();
    })`);
  };
  let load = 0;
  async function show(page: string) {
    const key = { machine: "local", session: "s", page, load: ++load };
    send("open", key);
    const { url, state } = await report(key.load);
    assert.equal(state, "attach", "The page did not open");
    await run(`{
      const view = document.createElement("webview");
      Object.assign(view, { id: ${JSON.stringify(page)}, src: ${JSON.stringify(url)}, partition: ${JSON.stringify(pagePartition)} });
      view.style.cssText = "display:flex;height:240px";
      document.getElementById("reply").append(view);
    }`);
    return key;
  }
  const guest = (): WebContents => {
    const found = webContents.getAllWebContents().filter((item) => item.hostWebContents === shell);
    assert.equal(found.length, 1, "Expected one page");
    return found[0]!;
  };

  await run(
    'document.body.innerHTML = \'<button id="before"></button><div id="reply" style="width:400px"></div><button id="after"></button><div id="beside" style="width:300px"></div>\'',
  );
  send("style", style("light", "#123456"));

  for (const [src, partition] of [
    ["https://example.test/", pagePartition],
    ["whaleshark-page://unknown/", pagePartition],
    ["about:blank", ""],
  ])
    await run(`{
      const view = document.createElement("webview");
      Object.assign(view, { src: ${JSON.stringify(src)}, partition: ${JSON.stringify(partition)} });
      document.body.append(view);
      setTimeout(() => view.remove(), 200);
    }`);

  const plain = await show("plain");
  assert.equal((await report(plain.load, "ready")).height, 150);
  const wc = guest();
  const inPage = (code: string): Promise<unknown> => wc.executeJavaScript(code);
  assert.deepEqual(
    await inPage("seen"),
    ["#123456", false],
    "The page did not start in the app's style",
  );
  assert.equal(await inPage("document.compatMode"), "CSS1Compat");
  const born = await inPage("born");

  await inPage('box.style.height = "210px"; field.value = "typed"');
  await report(plain.load, "height", (item) => item.height === 210);
  await inPage('box.style.height = "80px"');
  await report(plain.load, "height", (item) => item.height === 80);

  send("style", style("dark", "#abcdef"));
  await settled(
    wc,
    'getComputedStyle(document.documentElement).getPropertyValue("--accent") === "#abcdef" && matchMedia("(prefers-color-scheme: dark)").matches',
  );

  await inPage('box.style.height = "3000px"');
  await report(plain.load, "height", (item) => item.height === 3000);
  assert.equal(await inPage("getComputedStyle(document.documentElement).overflowY"), "hidden");
  send("whole", plain, true);
  for (const place of ["beside", "reply"])
    await run(
      `document.getElementById("${place}").moveBefore(document.getElementById("plain"), null)`,
    );
  await settled(wc, 'getComputedStyle(document.documentElement).overflowY === "visible"');
  await inPage("scrollTo(0, 400)");
  send("whole", plain, false);
  await settled(
    wc,
    'getComputedStyle(document.documentElement).overflowY === "hidden" && scrollY === 0',
  );
  send("whole", plain, true);
  await settled(wc, "scrollY === 400");
  assert.deepEqual(
    [await inPage("born"), await inPage("field.value")],
    [born, "typed"],
    "The page lost its state when it moved",
  );

  await run('document.getElementById("before").focus()');
  shell.focus();
  const press = (target: WebContents, keyCode: string, modifiers: "control"[] = []) => {
    target.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    target.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };
  press(shell, "Tab");
  await settled(wc, "document.activeElement === field && document.hasFocus()");
  send("shortcuts", [{ key: "k", ctrl: true, alt: false, shift: false }]);
  press(wc, "K", ["control"]);
  assert.equal((await report(plain.load, "shortcut")).shortcut, 0);
  press(wc, "Escape");
  assert.equal((await report(plain.load, "shortcut")).shortcut, "escape");
  press(wc, "A");
  await settled(wc, "keys.length");
  assert.deepEqual(await inPage("keys.filter((key) => key !== 'Tab')"), ["a"]);
  press(wc, "Tab");
  await settled(shell, 'document.activeElement.id === "after"');

  step.waitFor("a picture of the page and the name of a place in it");
  const place = await inPage(`{
    field.scrollIntoView();
    const { left, top, width, height } = field.getBoundingClientRect();
    ({ x: (left + width / 2) / innerWidth, y: (top + height / 2) / innerHeight });
  }`);
  assert.equal(await ask("element", plain, place), "the field “Name”");
  const picture = nativeImage.createFromDataURL(String(await ask("capture", plain)));
  const seen = picture.getSize();
  const ratio = Number(await inPage("innerWidth / innerHeight"));
  assert(Math.abs(seen.width / seen.height - ratio) < 0.05, "The picture is not what is in view");
  const [blue, green, red] = picture.toBitmap().subarray(-4 * seen.width);
  for (const [found, wanted] of [
    [red, 0xab],
    [green, 0xcd],
    [blue, 0xef],
  ])
    assert(
      Math.abs(found! - wanted!) < 6,
      `The picture has the background ${red}, ${green}, ${blue}`,
    );

  send("close", plain);
  assert(wc.isDestroyed(), "A closed page still runs");

  const window = await show("window");
  await report(window.load, "ready");
  await report(window.load, "height", (item) => item.height === 90);
  send("close", window);

  const leaving = await show("leaving");
  await report(leaving.load, "blocked");

  const hanging = await show("hanging");
  await report(hanging.load, "unresponsive");
  assert.equal(await run("1 + 1"), 2);

  await drawingSmoke(
    draw,
    () => send("style", style("dark", "#102030"), style("light", "#f0e0d0")),
    step,
  );

  clear();
  win.destroy();
}
