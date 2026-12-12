import { pagesReadParamsSchema, pagesReadResultSchema } from "@whaleshark/protocol";
import type { BrowserWindow, Rectangle } from "electron";
import { pageChannels } from "./page-channels";
import { pageView, preparePages, suppressLinks } from "./page-view";
import type { ServerIpc } from "./server-bridge";
import type { ChosenServer, Machines } from "./ssh/machines";
import { placeView, shortcuts } from "./view-placement";
import { fromOwnPage } from "./window-controls";

interface PageKey {
  machine: string;
  session: string;
  page: string;
  rev?: number;
  load: number;
}

interface Live {
  key: PageKey;
  view?: ReturnType<typeof placeView>;
  rect: Rectangle | null;
  ready: boolean;
  discard?: () => void;
}

function valid(key: unknown): key is PageKey {
  if (!key || typeof key !== "object") return false;
  const { machine, load, rev } = key as PageKey;
  return (
    Object.keys(key).every((k) => ["machine", "session", "page", "rev", "load"].includes(k)) &&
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
  server: ChosenServer,
  machines: Pick<Machines, "chosen" | "onChange">,
) {
  let prepared: ReturnType<typeof preparePages> | undefined;
  let bindings: ReturnType<typeof shortcuts> = [];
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
    row.discard?.();
    row.view?.end();
  }
  function clear() {
    for (const row of live.values()) end(row);
  }
  function touch(row: Live) {
    live.delete(row.key.page);
    live.set(row.key.page, row);
  }
  async function load(row: Live) {
    const { machine, session, page } = row.key;
    const state = server.state;
    if (state.machine !== machine || state.state !== "connected") return end(row, "offline");
    const reply = await server.request("pages.read", { session, page }, undefined, machine);
    if (!current(row)) return;
    const connected = () =>
      server.state.machine === machine &&
      server.state.state === "connected" &&
      server.state.connection === state.connection;
    if (!connected() || reply.machine !== machine) return end(row, "offline");
    if (reply.outcome === "error")
      return end(row, "error", { code: bound(reply.code), message: bound(reply.message) });
    if (reply.outcome === "failure") {
      if (reply.reason === "timeout")
        return end(row, "error", { code: "timeout", message: "The server did not answer in time" });
      return end(row, "offline");
    }
    if (reply.connection !== state.connection) return end(row, "offline");
    const parsed = pagesReadResultSchema.safeParse(reply.result);
    if (!parsed.success || parsed.data.page.id !== page)
      return end(row, "error", {
        code: "invalid",
        message: "The app could not read the server's answer",
      });
    if (parsed.data.page.removed) return end(row, "removed");
    const pages = await (prepared ??= preparePages()).catch(() => null);
    if (!current(row)) return;
    if (!pages) return end(row, "unsafe");
    if (!connected()) return end(row, "offline");
    const view = pageView(pages.partition);
    const wc = view.webContents;
    row.view = placeView(
      win,
      view,
      () => bindings,
      (shortcut) => report(row, "shortcut", { shortcut }),
    );
    const { url, discard } = pages.serve(parsed.data.html);
    row.discard = discard;
    wc.on("did-fail-load", (_event, _code, _message, address, main) => {
      if (main) end(row, address !== url ? "blocked" : "stopped");
    });
    wc.on("render-process-gone", () => end(row, "stopped"));
    wc.on("unresponsive", () => end(row, "unresponsive"));
    await wc.loadURL(url);
    if (!current(row)) return;
    await wc.setVisualZoomLevelLimits(1, 1);
    await suppressLinks(wc);
    if (!current(row)) return;
    if (!connected()) return end(row, "offline");
    row.ready = true;
    row.view.place(row.rect);
    report(row, "ready");
  }
  function open(key: PageKey) {
    if (key.machine !== server.state.machine) return;
    for (const row of live.values()) {
      if (row.key.machine !== key.machine || row.key.session !== key.session) end(row);
    }
    const old = live.get(key.page);
    if (old) {
      if (key.load <= old.key.load) return;
      end(old);
    }
    const first = live.values().next().value;
    if (live.size >= 4 && first) end(first, "evicted");
    const row: Live = { key, ready: false, rect: null };
    touch(row);
    void load(row).catch(() => end(row, "stopped"));
  }
  for (const action of ["open", "close", "place", "focus", "shortcuts"] as const) {
    ipc.on(pageChannels[action], (event, key, rect) => {
      if (win.isDestroyed() || !fromOwnPage(win, event)) return;
      if (action === "shortcuts") {
        bindings = shortcuts(key);
        return;
      }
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
      if (action === "focus") return row.view?.focus();
      row.rect = rect && typeof rect === "object" ? (rect as Rectangle) : null;
      if (row.rect) touch(row);
      if (row.ready) row.view?.place(row.rect);
    });
  }
  const unsubscribe = machines.onChange((list) => {
    for (const row of live.values()) {
      if (
        row.key.machine !== machines.chosen() ||
        !list.some((m) => m.id === row.key.machine && m.active)
      )
        end(row);
    }
  });
  win.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) clear();
  });
  win.webContents.on("render-process-gone", clear);
  win.webContents.on("destroyed", clear);
  win.on("closed", () => {
    unsubscribe();
    clear();
  });
  return clear;
}
