import { pageSelection } from "./page-selection";
import {
  pagesReadParamsSchema,
  pagesReadResultSchema,
  visualStyleSchema,
  type VisualStyle,
} from "@whaleshark/protocol";
import { app, type BrowserWindow, type WebContents } from "electron";
import { pageChannels } from "./page-channels";
import { onAppBackground, PageDrawing } from "./page-drawing";
import { elementAt } from "./page-element";
import { PageHealth } from "./page-health";
import {
  hostPages,
  preparePages,
  replyStyle,
  restylePage,
  showScheme,
  showScrolled,
  showStart,
  styledPage,
  suppressLinks,
} from "./page-view";
import { isRecord } from "./record";
import type { ServerIpc } from "./server-bridge";
import type { MachineServers, Machines } from "./ssh/machines";
import { claimed, shortcuts } from "./view-placement";
import { fromOwnPage } from "./window-controls";

export interface PageKey {
  machine: string;
  session: string;
  page: string;
  rev?: number;
  version?: number;
  load: number;
}

interface Live {
  key: PageKey;
  title: string;
  contents?: WebContents;
  height: number;
  /** Whether the page may use all its room and scroll, as it does outside the reply. */
  whole: boolean;
  replyStyle: Promise<string | undefined>;
  ready: boolean;
  connection?: number;
  prepare: () => void;
  served?: ReturnType<Awaited<ReturnType<typeof preparePages>>["serve"]>;
  unwatch?: () => void;
}

/** The most pages that run at once. */
const maxLive = 6;
/** Of the JPEG picture of a page that the person marks. */
const captureQuality = 90;
/** In CSS pixels. */
const maxHeight = 1_000_000;

function valid(key: unknown): key is PageKey {
  if (!key || typeof key !== "object") return false;
  const { machine, load, rev } = key as PageKey;
  return (
    Object.keys(key).every((k) =>
      ["machine", "session", "page", "rev", "version", "load"].includes(k),
    ) &&
    typeof machine === "string" &&
    /^(local|[a-f0-9]{12})$/.test(machine) &&
    Number.isSafeInteger(load) &&
    load > 0 &&
    (rev === undefined || (Number.isSafeInteger(rev) && rev > 0)) &&
    pagesReadParamsSchema.safeParse(key).success
  );
}

const bound = (s: string) => Array.from(s.slice(0, 4000)).slice(0, 2000).join("");

export function installPages(
  ipc: ServerIpc,
  win: BrowserWindow,
  server: MachineServers,
  machines: Pick<Machines, "onChange"> & { list(): { id: string; active: boolean }[] },
) {
  let prepared: ReturnType<typeof preparePages> | undefined;
  let partition: Awaited<ReturnType<typeof preparePages>>["partition"] | undefined;
  let style: VisualStyle | undefined;
  /** The style of the scheme the app does not show now. */
  let otherStyle: VisualStyle | undefined;
  const health = new PageHealth(() => app.getAppMetrics());
  const ready = () => (prepared ??= preparePages());
  const drawing = new PageDrawing(
    ready,
    (scheme) => (!scheme || scheme === style?.scheme ? style : otherStyle),
    health,
  );
  let bindings: ReturnType<typeof shortcuts> = [];
  let lastLoad = 0;
  const live = new Map<string, Live>();
  const current = (row: Live) => live.get(row.key.page) === row;
  function report(row: Live, state: string, details: object = {}) {
    if (current(row) && !win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send(pageChannels.changed, { load: row.key.load, state, ...details });
  }
  function end(row: Live, state?: string, details?: object) {
    if (!current(row)) return;
    if (state) report(row, state, details);
    live.delete(row.key.page);
    row.served?.discard();
    row.prepare();
    row.unwatch?.();
    if (!row.contents || row.contents.isDestroyed()) return;
    if (state === "unresponsive") row.contents.forcefullyCrashRenderer();
    row.contents.close({ waitForBeforeUnload: false });
  }
  /** What the app asks of a page can fail because the page is gone, which has its own report. */
  function ask(row: Live, action: (contents: WebContents) => Promise<unknown>) {
    const { contents } = row;
    if (contents && !contents.isDestroyed()) void action(contents).catch(() => {});
  }
  function fit(row: Live) {
    row.replyStyle = row.replyStyle
      .then(async (applied) => {
        const { contents } = row;
        if (!contents || contents.isDestroyed() || row.whole === (applied === undefined))
          return applied;
        if (applied === undefined) {
          await showStart(contents);
          return await contents.insertCSS(replyStyle, { cssOrigin: "user" });
        }
        await contents.removeInsertedCSS(applied);
        await showScrolled(contents);
        return undefined;
      })
      .catch(() => undefined);
    return row.replyStyle;
  }
  function attach(row: Live, contents: WebContents) {
    row.contents = contents;
    row.unwatch = health.watch(contents, (reason) => end(row, reason));
    contents.on("will-frame-navigate", (event) => {
      if (event.isMainFrame) end(row, "blocked");
    });
    contents.on("did-fail-load", (_event, _code, _message, address, main) => {
      if (main) end(row, address !== row.served?.url ? "blocked" : "stopped");
    });
    contents.on("did-navigate", (_event, address) => {
      if (address !== row.served?.url) return end(row, "blocked");
      // A scheme set before the page has its renderer is lost.
      void Promise.allSettled([style && showScheme(contents, style.scheme)]).then(row.prepare);
    });
    contents.on("render-process-gone", () => end(row, "stopped"));
    contents.on("unresponsive", () => end(row, "unresponsive"));
    contents.on("preferred-size-changed", (_event, size) => {
      const height = Math.ceil(size.height / contents.getZoomFactor());
      if (!Number.isFinite(height) || height < 0) return;
      row.height = Math.min(height, maxHeight);
      if (row.ready) report(row, "height", { height: row.height });
    });
    let selection = 0;
    function readSelection(read: boolean) {
      if (!row.ready) return;
      const turn = ++selection;
      if (!read) return report(row, "selection", { words: null });
      ask(row, async (view) => {
        const words = await pageSelection(view);
        if (turn === selection) report(row, "selection", { words });
      });
    }
    contents.on("before-mouse-event", (_event, mouse) => {
      if (mouse.type === "mouseUp") readSelection(true);
      if (mouse.type === "mouseDown" || mouse.type === "mouseWheel") readSelection(false);
    });
    contents.on("before-input-event", (event, input) => {
      if (input.type === "keyUp") readSelection(true);
      const shortcut = claimed(input, bindings);
      if (shortcut === undefined) return;
      event.preventDefault();
      if (input.type === "keyDown" && !input.isAutoRepeat) report(row, "shortcut", { shortcut });
    });
    contents.once("did-finish-load", () => {
      void finish(row, contents).catch(() => end(row, "stopped"));
    });
  }
  async function finish(row: Live, contents: WebContents) {
    if (!current(row)) return;
    await contents.setVisualZoomLevelLimits(1, 1);
    await suppressLinks(contents);
    if (style) await restylePage(contents, style);
    await fit(row);
    if (!current(row)) return;
    if (!connected(row)) return end(row, "offline");
    row.ready = true;
    void fit(row);
    report(row, "ready", { title: row.title, height: row.height });
  }
  hostPages(
    win.webContents,
    () => partition,
    (url) => {
      const row = [...live.values()].find((row) => row.served?.url === url && !row.contents);
      return row && ((contents) => attach(row, contents));
    },
  );
  function clear() {
    for (const row of live.values()) end(row);
    drawing.close();
  }
  const active = (id: string) => machines.list().some((m) => m.id === id && m.active);
  function connected(row: Live) {
    const state = server.getState(row.key.machine);
    return (
      active(row.key.machine) &&
      state?.machine === row.key.machine &&
      state.state === "connected" &&
      state.connection === row.connection
    );
  }
  async function load(row: Live) {
    const { machine, session, page, version } = row.key;
    const state = server.getState(row.key.machine);
    if (state?.machine !== machine || state.state !== "connected") return end(row, "offline");
    row.connection = state.connection;
    const reply = await server.request(
      "pages.read",
      version === undefined ? { session, page } : { session, page, version },
      undefined,
      machine,
      row.connection,
    );
    if (!current(row)) return;
    if (!connected(row) || reply.machine !== machine) return end(row, "offline");
    if (reply.outcome === "error")
      return end(row, "error", { code: bound(reply.code), message: bound(reply.message) });
    if (reply.outcome === "failure") {
      if (reply.reason === "timeout")
        return end(row, "error", { code: "timeout", message: "The server did not answer in time" });
      return end(row, "offline");
    }
    if (reply.connection !== row.connection) return end(row, "offline");
    const parsed = pagesReadResultSchema.safeParse(reply.result);
    if (!parsed.success || parsed.data.page.id !== page)
      return end(row, "error", {
        code: "invalid",
        message: "The app could not read the server's answer",
      });
    if (parsed.data.page.removed) return end(row, "removed");
    const pages = await ready().catch(() => null);
    if (!current(row)) return;
    if (!pages) return end(row, "unsafe");
    if (!connected(row)) return end(row, "offline");
    partition = pages.partition;
    const held = new Promise<void>((resolve) => {
      row.prepare = resolve;
    });
    row.served = pages.serve(styledPage(parsed.data.html, style, held));
    row.title = parsed.data.page.title;
    report(row, "attach", { url: row.served.url });
  }
  function open(key: PageKey) {
    if (!active(key.machine) || key.load <= lastLoad) return;
    lastLoad = key.load;
    for (const row of live.values()) {
      if (row.key.machine !== key.machine || row.key.session !== key.session) end(row);
    }
    const old = live.get(key.page);
    if (old) end(old);
    if (live.size >= maxLive) {
      const rows = [...live.values()];
      end(rows.find((row) => !row.whole) ?? rows[0]!, "evicted");
    }
    const row: Live = {
      key,
      title: "",
      height: 0,
      whole: false,
      replyStyle: Promise.resolve(undefined),
      ready: false,
      prepare: () => {},
    };
    live.set(key.page, row);
    void load(row).catch(() => end(row, "stopped"));
  }
  function restyle(value: unknown, other: unknown) {
    const parsed = visualStyleSchema.safeParse(value);
    if (!parsed.success) return;
    const next = parsed.data;
    style = next;
    otherStyle = isRecord(other)
      ? visualStyleSchema.safeParse({ ...other, faces: next.faces }).data
      : undefined;
    for (const row of live.values()) {
      ask(row, (contents) => showScheme(contents, next.scheme));
      ask(row, (contents) => restylePage(contents, next));
    }
  }
  for (const action of ["open", "close", "whole", "style", "shortcuts"] as const) {
    ipc.on(pageChannels[action], (event, key, more) => {
      if (win.isDestroyed() || !fromOwnPage(win, event)) return;
      if (action === "shortcuts") {
        bindings = shortcuts(key);
        return;
      }
      if (action === "style") return restyle(key, more);
      if (!valid(key)) return;
      if (action === "open") return open(key);
      const row = live.get(key.page);
      if (
        !row ||
        row.key.load !== key.load ||
        row.key.machine !== key.machine ||
        row.key.session !== key.session
      )
        return;
      if (action === "close") return end(row);
      row.whole = more === true;
      if (row.ready) void fit(row);
    });
  }
  /** The contents of a page that shows, for a request of the app's own window. */
  function shown(event: Parameters<typeof fromOwnPage>[1], key: unknown) {
    if (win.isDestroyed() || !fromOwnPage(win, event) || !valid(key)) return undefined;
    const row = live.get(key.page);
    const isSame =
      row?.key.load === key.load &&
      row.key.machine === key.machine &&
      row.key.session === key.session;
    return isSame && row.ready && !row.contents?.isDestroyed() ? row.contents : undefined;
  }
  ipc.handle(pageChannels.capture, async (event, key) => {
    const contents = shown(event, key);
    if (!contents || !style) return null;
    try {
      const picture = await onAppBackground(contents, style, await contents.capturePage());
      return `data:image/jpeg;base64,${picture.toJPEG(captureQuality).toString("base64")}`;
    } catch {
      return null;
    }
  });
  ipc.handle(pageChannels.element, async (event, key, place) => {
    const contents = shown(event, key);
    return contents ? elementAt(contents, place).catch(() => null) : null;
  });
  const unsubscribe = machines.onChange((list) => {
    for (const row of live.values()) {
      if (!list.some((m) => m.id === row.key.machine && m.active)) end(row);
      else if (!row.ready && !connected(row)) end(row, "offline");
    }
  });
  win.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) {
      lastLoad = 0;
      clear();
    }
  });
  win.webContents.on("render-process-gone", clear);
  win.webContents.on("destroyed", clear);
  win.on("closed", () => {
    unsubscribe();
    clear();
  });
  return { clear, draw: drawing.draw };
}
