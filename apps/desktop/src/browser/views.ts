import {
  websiteAddress,
  agentIdSchema,
  browserPreview,
  pageMarkCommand,
  browserOpenInput,
  type BrowserPreview,
  BrowserReadError,
  browserDeadlineMs,
  type BrowserActInput,
  type BrowserActResult,
  type BrowserFilmEnding,
  type BrowserOpenParams,
  type BrowserOpenResult,
  type BrowserReadResult,
} from "@whaleshark/protocol";
import { markPicture, picture, pointedAt, screenshot } from "./point";
import { readPage, metadata, perform, settled, documentCurrent, discard } from "./reader";
import {
  screen,
  session,
  type BrowserWindow,
  type WebContents,
  type WebContentsView,
  type Session,
  type Rectangle,
} from "electron";
import { randomBytes } from "node:crypto";
import { showScheme, isolatedView, restrictPageSession } from "../page-view";
import { placeView, shortcuts } from "../view-placement";
import { browserChannels } from "../server-channels";
import { positive, targetValid, type Target, type Forwards, type Choice } from "./forwards";
import { bounded, destination } from "./address";
import { filmPage, type PageFilm } from "./film";
import type { FilmedLine, Withdraw } from "./shares";
import { newWindows } from "./new-window";
import { websiteNetwork, websitePort } from "./website-network";
import { guard, keepDocument, pin, requests, sink } from "./network";

interface AgentPage {
  id: string;
  agent: string;
  generation: string;
  closed?: (byPerson: boolean) => void;
  opening?: {
    loaded: (result: BrowserOpenResult) => void;
    failed: (error: BrowserReadError) => void;
  };
}
type State =
  | "loading"
  | "loaded"
  | "blocked"
  | "certificate"
  | "login"
  | "failed"
  | "evicted"
  | "offline"
  | "empty"
  | "timeout";
interface Slot {
  partition: Session;
  ready: Promise<boolean>;
  busy: boolean;
  broken: boolean;
}
interface Film {
  page: PageFilm;
  ending?: BrowserFilmEnding;
  finish: (reason: BrowserFilmEnding) => void;
  interrupt: () => void;
}
interface View {
  target: Target;
  agentPage?: AgentPage;
  choice: Choice;
  slot: Slot;
  view: number;
  load: number;
  state: State;
  pending?: string;
  stopNetwork?: () => void;
  refused?: true;
  denied?: true;
  attempted?: string;
  retryFamily?: () => true | undefined;
  committed?: number;
  address: string;
  title: string;
  marking?: string;
  timer?: ReturnType<typeof setTimeout>;
  wc?: WebContents;
  search?: {
    request: number;
    finish: (result?: { current: number; total: number }) => void;
  };
  shown?: WebContentsView;
  preview?: BrowserPreview;
  scheme?: "light" | "dark";
  scale?: number;
  presses?: ReturnType<typeof newWindows>;
  placement?: ReturnType<typeof placeView>;
  sharing?: "starting" | "shared" | "stopped" | "failed";
  actions?: true;
  document?: string;
  action?: {
    cancel: (code?: BrowserReadError["code"]) => void;
    placed: () => void;
    navigation: (url: string) => void;
  };
  withdraw?: Withdraw;
  film?: Film;
  reading?: { cancel: () => void; timer: ReturnType<typeof setTimeout> };
  retire: () => void;
}
function tabKey(t: Target, page?: string) {
  return JSON.stringify([t.machine, t.session, page]);
}
function key(t: Target, page?: string) {
  return JSON.stringify([t.machine, t.route, t.session, page]);
}
function pagePort(url: URL) {
  return Number(url.port || (url.protocol === "https:" ? 443 : 80));
}
function bounds(value: unknown): value is Rectangle | null {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Object.keys(value).length !== 4) return false;
  const { x, y, width, height } = value as Rectangle;
  return [x, y, width, height].every(Number.isFinite);
}

export async function clean(partition: Session) {
  partition.webRequest.onBeforeRequest((_details, done) => done({ cancel: true }));
  partition.webRequest.onHeadersReceived(null);
  await partition.closeAllConnections();
  await partition.clearAuthCache();
  await partition.clearCache();
  await partition.clearData();
  await partition.clearStorageData();
  await partition.closeAllConnections();
}

export function browsers(
  win: BrowserWindow,
  forwards: Pick<Forwards, "select" | "selectAgent" | "request" | "watch" | "website">,
  devPort: number,
) {
  const live = new Map<string, View>();
  const previews = new Map<string, { preview: BrowserPreview; scheme: "light" | "dark" }>();
  const ended = new Map<string, ReturnType<typeof snapshot>>();
  const development: Slot[] = [];
  const websites: Slot[] = [];
  const maxViews = 4;
  let serial = 0;
  let bindings: ReturnType<typeof shortcuts> = [];
  let listener: ReturnType<typeof sink> | undefined;
  let closed = false;
  let reservedPort: number | undefined;
  function agentViews(target: Target) {
    return [...live.values()].filter((row) => row.agentPage && key(row.target) === key(target));
  }
  function current(row: View) {
    return live.get(key(row.target, row.agentPage?.id)) === row && row.choice.current();
  }
  function allowed(row: View, url: string) {
    return (
      current(row) &&
      (row.choice.website ? !!websiteAddress(url) : destination(url, row.choice.url.origin))
    );
  }
  function historyAddress(row: View, offset: number) {
    const h = row.wc?.navigationHistory;
    if (!h || !h.canGoToOffset(offset)) return;
    const entry = h.getEntryAtIndex(h.getActiveIndex() + offset);
    if (entry && allowed(row, entry.url)) return entry.url;
  }
  function snapshot(row: View) {
    const { remoteOrigin, website } = row.choice;
    const local = row.pending ? row.attempted : row.address;
    const original =
      row.state !== "empty" && remoteOrigin && local?.startsWith(row.choice.url.origin + "/")
        ? remoteOrigin + local.slice(row.choice.url.origin.length)
        : undefined;
    const active = !!row.wc && !row.wc.isDestroyed() && current(row);
    return {
      ...row.target,
      ...(website && { website }),
      ...(original && { original }),
      ...(row.refused && { refused: true }),
      ...(row.agentPage && { agentPage: row.agentPage.id }),
      view: row.view,
      load: row.load,
      state: row.state,
      preview: row.state === "empty" ? undefined : row.preview,
      scheme: row.scheme,
      scale: row.scale,
      sharing: row.sharing,
      actions: row.actions,
      pointing: true,
      liveMarks: true,
      filming: row.film && !row.film.ending ? true : undefined,
      address: row.address,
      attempted: row.state !== "empty" && (row.pending || !row.address) ? row.attempted : undefined,
      title: row.title,
      find: active || undefined,
      back: active && !!historyAddress(row, -1),
      forward: active && !!historyAddress(row, 1),
    };
  }
  /** The film holds what the agent could not read now. */
  function holdFilm(row: View, isHidden = false) {
    row.film?.page.hold((isHidden && !row.agentPage) || !readable(row));
  }
  function send(row: View, shortcut?: number | "escape") {
    holdFilm(row);
    if (row.agentPage && row.wc && readable(row)) {
      if (row.sharing === "shared")
        row.agentPage.opening?.loaded(metadata(row.wc, row.choice.serverOrigin));
      row.action?.placed();
    }
    if (!win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send(browserChannels.view, { ...snapshot(row), shortcut });
  }
  function readable(row: View) {
    return (
      row.state === "loaded" &&
      (row.placement?.visible() || (row.agentPage && row.sharing === "shared")) &&
      row.wc &&
      !row.wc.isDestroyed() &&
      row.wc.getURL() === row.address &&
      allowed(row, row.address)
    );
  }
  function read(row: View, from: number, part: "outline" | "text", signal: AbortSignal) {
    return new Promise<BrowserReadResult>((resolve, reject) => {
      if (row.sharing !== "shared") throw new BrowserReadError("browser_not_shared");
      if (signal.aborted || !row.wc || !readable(row)) throw new BrowserReadError();
      if (row.reading || row.action) throw new BrowserReadError("limit_reached");
      if (part === "outline" && !row.actions) throw new BrowserReadError("not_allowed");
      if (row.actions) row.document ??= randomBytes(16).toString("hex");
      const document = new AbortController();
      const cancel = () => {
        document.abort();
        signal.removeEventListener("abort", cancel);
        reject(
          new BrowserReadError(
            row.sharing === "shared" ? "browser_unavailable" : "browser_not_shared",
          ),
        );
      };
      const timer = setTimeout(() => {
        reject(new BrowserReadError("timed_out"));
        end(row, "timeout");
      }, browserDeadlineMs);
      row.reading = { cancel, timer };
      signal.addEventListener("abort", cancel, { once: true });
      const finish = () => {
        signal.removeEventListener("abort", cancel);
        clearTimeout(timer);
        row.reading = undefined;
      };
      void readPage(
        row.wc,
        from,
        document.signal,
        part,
        row.document,
        row.choice.serverOrigin,
      ).then(
        (page) => {
          finish();
          if (!signal.aborted && row.sharing === "shared" && readable(row)) resolve(page);
          else cancel();
        },
        () => {
          finish();
          cancel();
        },
      );
    });
  }
  async function capture(row: View, document: string, signal: AbortSignal) {
    const wc = row.wc;
    if (!wc || !row.agentPage || row.sharing !== "shared" || !row.actions)
      throw new BrowserReadError("browser_not_shared");
    if (row.reading || row.action) throw new BrowserReadError("limit_reached");
    const valid = () =>
      current(row) &&
      row.wc === wc &&
      row.sharing === "shared" &&
      row.document === document &&
      readable(row);
    return screenshot(
      wc,
      signal,
      async () => !!(valid() && (await documentCurrent(wc, document)) && valid()),
    );
  }

  function act(row: View, input: BrowserActInput, signal: AbortSignal) {
    return new Promise<BrowserActResult>((resolve, reject) => {
      if (!row.actions || row.sharing !== "shared")
        throw new BrowserReadError("browser_not_shared");
      if (row.reading || row.action) throw new BrowserReadError("limit_reached");
      if (input.document !== row.document) throw new BrowserReadError("not_found");
      const wc = row.wc;
      if (!wc || signal.aborted || !current(row)) throw new BrowserReadError();
      const before = row.address;
      let phase: "waiting" | "checking" | "performing" | "expecting" | "loading" | "quiet" =
        "waiting";
      let observed: string | undefined;
      let expected: string | undefined;
      let timer: ReturnType<typeof setTimeout>;
      const abort = () => cancel();
      function finish() {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        row.action = undefined;
      }
      function cancel(code: BrowserReadError["code"] = "browser_unavailable") {
        if (row.action !== pending) return;
        finish();
        reject(new BrowserReadError(code));
      }
      function complete() {
        if (row.action !== pending) return;
        if (signal.aborted || !readable(row) || !row.wc || !row.actions) return cancel();
        finish();
        resolve({ ...metadata(row.wc, row.choice.serverOrigin), changed: before !== row.address });
      }
      function navigation(url: string) {
        if (phase === "performing" && !observed) {
          observed = url;
          return;
        }
        if (phase !== "expecting" || expected !== url) return cancel("not_found");
        phase = "loading";
      }
      function expectLoad(url: string) {
        expected = url;
        phase = "expecting";
        if (observed) {
          navigation(observed);
          placed();
        }
      }
      function placed() {
        if (row.action !== pending || !readable(row)) return;
        if (phase === "loading") return complete();
        if (phase !== "waiting") return;
        if (signal.aborted || input.document !== row.document || !wc) return cancel("not_found");
        phase = "checking";
        clearTimeout(timer);
        timer = setTimeout(() => cancel("timed_out"), 5000);
        const deadline = Date.now() + 5000;
        void documentCurrent(wc, input.document)
          .then((valid) => {
            if (row.action !== pending) return;
            if (!valid || row.document !== input.document) return cancel("not_found");
            if (signal.aborted || !readable(row)) return cancel();
            if (Date.now() >= deadline) return cancel("timed_out");
            dispatch(wc, deadline);
          })
          .catch(() => cancel());
      }
      function dispatch(wc: WebContents, deadline: number) {
        switch (input.action) {
          case "navigate": {
            const server = row.choice.serverOrigin;
            if (!destination(input.url, server ?? row.choice.url.origin))
              return cancel("not_allowed");
            const address = new URL(input.url);
            if (server) {
              address.hostname = row.choice.url.hostname;
              address.port = row.choice.url.port;
            }
            if (!allowed(row, address.href)) return cancel("not_allowed");
            expectLoad(address.href);
            navigate(row, address.href);
            break;
          }
          case "back":
          case "forward":
          case "reload":
            if (!move(row, wc, input.action, expectLoad)) cancel("not_allowed");
            break;
          default:
            phase = "performing";
            row.presses?.forget();
            void perform(wc, input, deadline)
              .then(async (url) => {
                if (row.action !== pending) return;
                if (url) return expectLoad(url);
                if (observed) return cancel("not_found");
                phase = "quiet";
                if (await settled(wc)) complete();
              })
              .catch((error: unknown) => {
                cancel(error instanceof BrowserReadError ? error.code : undefined);
              });
        }
      }
      const pending = { cancel, placed, navigation };
      row.action = pending;
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(abort, 500);
      placed();
    });
  }
  async function film(row: View, line: FilmedLine, signal: AbortSignal) {
    if (!row.actions || row.sharing !== "shared") throw new BrowserReadError("browser_not_shared");
    if (row.film) throw new BrowserReadError("limit_reached");
    const { wc, shown } = row;
    if (!wc || !shown) throw new BrowserReadError();
    const { scaleFactor } = screen.getDisplayMatching(win.getBounds());
    const { width, height } = shown.getBounds();
    const size = row.preview?.size ?? { width: width * scaleFactor, height: height * scaleFactor };
    const page = filmPage(wc, size, line, () => film.finish("failed"), !!row.preview?.size);
    const finish = async (reason: BrowserFilmEnding) => {
      const pending = film.ending;
      if (pending && !(pending === "asked" && reason === "person")) return;
      film.ending = reason;
      if (reason === "person") line.stopped();
      if (pending) return;
      if (current(row)) send(row);
      await page.finish();
      if (row.film !== film) return;
      row.film = undefined;
      line.ended(film.ending);
    };
    const film: Film = {
      page,
      finish: (reason) => void finish(reason),
      interrupt: () => line.ended(film.ending ?? "failed"),
    };
    row.film = film;
    send(row);
    const isBegun = await page.began.then(
      () => true,
      () => false,
    );
    if (isBegun && !film.ending && row.film === film && !signal.aborted)
      return () => film.finish("asked");
    page.close();
    if (film.ending) throw new BrowserReadError("not_allowed");
    if (row.film === film) row.film = undefined;
    if (current(row)) send(row);
    throw new BrowserReadError();
  }
  function share(row: View, agent: string, actions?: true) {
    if (row.withdraw || (!row.agentPage && !readable(row))) return;
    row.sharing = "starting";
    row.actions = actions;
    row.withdraw = row.choice.browser?.(
      row.target.session,
      agent,
      ({ from, part }, signal) => read(row, from, part, signal),
      (state) => {
        row.sharing = state;
        if (state !== "shared") {
          row.agentPage?.opening?.failed(new BrowserReadError("browser_not_shared"));
          row.withdraw = undefined;
          if (row.document && row.wc && !row.wc.isDestroyed() && current(row))
            discard(row.wc, row.document);
          row.document = undefined;
          row.actions = undefined;
          row.action?.cancel("browser_not_shared");
          row.reading?.cancel();
          row.film?.page.close();
          row.film = undefined;
        }
        if (current(row)) send(row);
      },
      actions ? ({ input }, signal) => act(row, input, signal) : undefined,
      actions ? (line, signal) => film(row, line, signal) : undefined,
      row.agentPage?.generation,
      row.agentPage ? ({ document }, signal) => capture(row, document, signal) : undefined,
    );
    if (!row.withdraw) {
      row.actions = undefined;
      row.sharing = "failed";
    }
    send(row);
  }
  function stopMarking(row: View) {
    const token = row.marking;
    row.marking = undefined;
    if (!token || !row.wc || row.wc.isDestroyed()) return;
    void markPicture(row.wc, token, { kind: "stop" }).catch(() => undefined);
    if (!row.agentPage) row.wc.setBackgroundThrottling(true);
  }
  function end(row: View, state: State, by: "person" | "retry" | "app" = "app") {
    const id = key(row.target, row.agentPage?.id);
    if (live.get(id) !== row) return;
    stopMarking(row);
    stopFind(row);
    live.delete(id);
    row.stopNetwork?.();
    if (row.agentPage) {
      if (by === "retry") row.film?.interrupt();
      else row.agentPage.opening?.failed(new BrowserReadError());
      row.withdraw?.(by === "person" ? "stopped" : "failed", by !== "retry");
      row.agentPage.closed?.(by === "person");
      previews.delete(tabKey(row.target, row.agentPage.id));
      state = "empty";
    } else row.withdraw?.();
    clearTimeout(row.reading?.timer);
    row.choice.signal.removeEventListener("abort", row.retire);
    clearTimeout(row.timer);
    row.state = state;
    if (row.address && !row.pending) row.attempted = undefined;
    row.address = row.title = "";
    row.load = ++serial;
    if (state !== "empty") ended.set(id, snapshot(row));
    if (ended.size > 128) ended.delete(ended.keys().next().value!);
    send(row);
    const { slot } = row;
    const wc = row.shown?.webContents;
    const destroyed =
      wc && !wc.isDestroyed()
        ? new Promise<void>((resolve) => wc.once("destroyed", () => resolve()))
        : Promise.resolve();
    if (wc && !wc.isDestroyed()) {
      wc.stop();
      if (!row.placement) wc.close({ waitForBeforeUnload: false });
    }
    row.placement?.end();
    row.choice.release?.();
    slot.busy = false;
    slot.ready = slot.ready
      .then(async (ok) => {
        if (!ok) return false;
        await destroyed;
        await clean(slot.partition);
        return true;
      })
      .catch(() => {
        slot.broken = true;
        return false;
      });
  }
  function sync() {
    for (const row of live.values()) if (!current(row)) end(row, "offline");
  }
  function usesLocalPort(port: number) {
    return [...live.values()].some(
      (row) =>
        !row.choice.website && row.target.machine === "local" && pagePort(row.choice.url) === port,
    );
  }
  function stopFind(row: View) {
    if (!row.search) return;
    row.search.finish();
    row.search = undefined;
    if (row.wc && !row.wc.isDestroyed()) row.wc.stopFindInPage("clearSelection");
  }
  function start(row: View, url: string, attempted = url) {
    stopMarking(row);
    stopFind(row);
    row.reading?.cancel();
    row.document = undefined;
    row.action?.navigation(url);
    row.retryFamily = undefined;
    row.refused = row.denied = undefined;
    row.pending = url;
    row.attempted = attempted;
    row.placement?.place(null);
    clearTimeout(row.timer);
    row.state = "loading";
    const load = (row.load = ++serial);
    row.timer = setTimeout(() => {
      if (row.load === load) end(row, "timeout");
    }, 30000);
    send(row);
  }
  function report(row: View, state: "blocked" | "certificate" | "login") {
    if (!current(row)) return;
    stopMarking(row);
    row.agentPage?.opening?.failed(new BrowserReadError("not_allowed"));
    row.reading?.cancel();
    row.action?.cancel("not_allowed");
    if (state === "blocked") {
      if (row.choice.website && row.pending) return end(row, "blocked");
      clearTimeout(row.timer);
      row.pending = undefined;
    } else {
      setImmediate(() => {
        if (current(row) && row.state === state) end(row, state);
      });
    }
    row.state = state;
    send(row);
  }
  function navigate(row: View, url: string, attempted = url) {
    if (!row.wc || !allowed(row, url)) return end(row, "offline");
    start(row, url, attempted);
    loadAddress(row, row.wc, url);
  }
  function follow(row: View, url: string) {
    const { load } = row;
    setImmediate(() => {
      if (!current(row) || row.load !== load || row.state === "loading") return;
      if (allowed(row, url)) navigate(row, url);
      else report(row, "blocked");
    });
  }
  function retryConnection(row: View, code: unknown) {
    if (row.state !== "loading" || !row.retryFamily) return;
    const refused = row.choice.serverOrigin
      ? row.choice.streamResult?.() === "connect_failed"
      : code === -102 || code === "ERR_CONNECTION_REFUSED";
    if (refused) return row.retryFamily();
  }
  function failedLoad(row: View, code: unknown) {
    if (retryConnection(row, code)) return;
    if (
      code === -102 ||
      code === "ERR_CONNECTION_REFUSED" ||
      row.choice.streamResult?.() === "connect_failed"
    )
      row.refused = true;
    if (row.denied) return end(row, "blocked");
    if (
      row.choice.streamResult?.() === "timed_out" ||
      code === -7 ||
      code === -118 ||
      code === "ERR_TIMED_OUT" ||
      code === "ERR_CONNECTION_TIMED_OUT"
    )
      return end(row, "timeout");
    if (
      (typeof code === "number" && code <= -200 && code > -300) ||
      (typeof code === "string" && code.startsWith("ERR_CERT_"))
    )
      return end(row, "certificate");
    end(row, "failed");
  }
  function loadAddress(row: View, wc: WebContents, url: string) {
    const load = row.load;
    void wc.loadURL(url).catch((error: unknown) => {
      if (!current(row) || row.load !== load || row.state !== "loading") return;
      failedLoad(row, error instanceof Error && "code" in error ? error.code : undefined);
    });
  }
  async function attach(row: View) {
    const partition = row.slot.partition;
    requests(
      partition,
      row.choice.website ? undefined : row.choice.url.origin,
      () => current(row),
      () => report(row, "blocked"),
    );
    const view = isolatedView(partition);
    row.shown = view;
    const wc = view.webContents;
    if (row.agentPage) {
      wc.setBackgroundThrottling(false);
      view.setBounds({ x: 0, y: 0, width: 1280, height: 720 });
    }
    row.placement = placeView(
      win,
      view,
      () => bindings,
      (shortcut) => {
        if (current(row)) send(row, shortcut);
      },
      () => {
        if (row.agentPage) return;
        row.reading?.cancel();
        holdFilm(row, true);
        if (!row.pending) row.action?.cancel();
      },
      (bounds, zoom) => {
        const size = row.preview?.size;
        if (!size) return;
        const scale = Math.min(zoom, bounds.width / size.width, bounds.height / size.height);
        wc.setZoomFactor(1);
        wc.enableDeviceEmulation({
          screenPosition: "desktop",
          screenSize: size,
          viewPosition: { x: 0, y: 0 },
          viewSize: size,
          deviceScaleFactor: 0,
          scale,
        });
        if (row.scale !== scale / zoom) {
          row.scale = scale / zoom;
          send(row);
        }
        const width = Math.min(bounds.width, 2 * Math.ceil((size.width * scale) / 2));
        const height = Math.min(bounds.height, 2 * Math.ceil((size.height * scale) / 2));
        return {
          x: bounds.x + (bounds.width - width) / 2,
          y: bounds.y + (bounds.height - height) / 2,
          width,
          height,
        };
      },
    );
    wc.on("found-in-page", (_event, result) => {
      if (result.finalUpdate && result.requestId === row.search?.request && current(row))
        row.search.finish({ current: result.activeMatchOrdinal, total: result.matches });
    });
    wc.on("render-process-gone", () => end(row, "failed"));
    wc.on("destroyed", () => end(row, "failed"));
    if (row.scheme) {
      if (row.preview?.size) view.setBounds({ x: 0, y: 0, ...row.preview.size });
      // Chromium loses a colour override made before the view has a renderer.
      await wc.loadURL("about:blank");
      if (!current(row)) return;
      await showScheme(wc, row.scheme);
      if (!current(row)) return;
    }
    row.wc = wc;
    let failed: number | undefined;
    guard(
      wc,
      (url) => allowed(row, url),
      (state) => report(row, state),
      (url) => !row.choice.website || row.pending === url,
    );
    row.presses = newWindows(wc, (url) => follow(row, url));
    wc.on("did-start-navigation", (event) => {
      if (!event.isMainFrame || !current(row) || !allowed(row, event.url) || event.isSameDocument)
        return;
      if (row.state !== "loading" || row.pending !== event.url) start(row, event.url);
    });
    wc.on("will-redirect", (e) => {
      if (e.isMainFrame && allowed(row, e.url)) {
        row.retryFamily = undefined;
        row.pending = e.url;
      }
    });
    function commit(url: string) {
      if (!current(row) || wc.getURL() !== url) return;
      if (!allowed(row, url)) {
        const load = row.load;
        setImmediate(() => {
          if (row.load === load) end(row, "failed");
        });
        return;
      }
      if (row.address !== url) stopMarking(row);
      row.address = url;
      row.title = Array.from(wc.getTitle().slice(0, 240)).slice(0, 120).join("");
      send(row);
    }
    wc.on("did-navigate", (_e, url) => {
      if (!current(row) || wc.getURL() !== url) return;
      if (row.pending !== url && allowed(row, url)) return;
      row.committed = row.load;
      commit(url);
    });
    wc.on("did-navigate-in-page", (_e, url, main) => {
      if (!main || !current(row) || wc.getURL() !== url) return;
      row.reading?.cancel();
      row.document = undefined;
      if (row.pending !== url) row.action?.navigation(url);
      if (row.pending === url) {
        row.pending = undefined;
        clearTimeout(row.timer);
        row.state = "loaded";
      }
      commit(url);
      row.action?.placed();
    });
    wc.on("page-title-updated", () => {
      if (row.address) commit(row.address);
    });
    wc.on("dom-ready", () => {
      if (row.choice.website) return finishLoad();
      const document = row.committed;
      keepDocument(wc, () => {
        if (!current(row) || document !== row.committed) return false;
        if (!row.pending || row.committed === row.load) report(row, "blocked");
        return true;
      });
    });
    wc.on("did-finish-load", finishLoad);
    function finishLoad() {
      if (
        !current(row) ||
        failed === row.load ||
        !row.pending ||
        row.committed !== row.load ||
        row.address !== wc.getURL()
      )
        return;
      if (!allowed(row, wc.getURL())) return end(row, "failed");
      row.pending = undefined;
      clearTimeout(row.timer);
      if (row.state === "loading") row.state = "loaded";
      commit(wc.getURL());
    }
    wc.on("did-fail-load", (_event, code, _message, url, main) => {
      if (!main || code === -3 || !current(row)) return;
      const refused = row.state === "blocked" && !allowed(row, url);
      if (!refused && row.pending !== url) return;
      const load = (failed = row.load);
      setImmediate(() => {
        if (load !== row.load || !current(row) || wc.getURL() !== url) return;
        if (!refused && row.pending !== url) return;
        if (!refused && row.state === "loading") return failedLoad(row, code);
        if (refused && row.address && allowed(row, row.address)) {
          navigate(row, row.address);
          report(row, "blocked");
        } else
          end(row, row.state === "login" || row.state === "certificate" ? row.state : "failed");
      });
    });
    // Chromium tells of a download and of an empty answer only by this, and the page before it stays.
    wc.on("did-stop-loading", () => {
      if (!current(row) || row.state !== "loading" || wc.isLoadingMainFrame()) return;
      if ([row.committed, failed].includes(row.load)) return;
      if (!row.address || wc.getURL() !== row.address || !allowed(row, row.address)) return;
      row.pending = undefined;
      clearTimeout(row.timer);
      row.state = "loaded";
      send(row);
    });
    if (row.preview) send(row);
    loadAddress(row, wc, row.choice.url.href);
  }
  function acquire(slots: Slot[]) {
    let slot = slots.find((s) => !s.busy && !s.broken);
    if (!slot && slots.length < maxViews) {
      const partition = session.fromPartition(randomBytes(16).toString("hex"), { cache: false });
      slot = { partition, ready: Promise.resolve(true), busy: false, broken: true };
      slots.push(slot);
      restrictPageSession(partition);
      slot.broken = false;
    }
    return slot;
  }
  function open(
    target: Target,
    connection: number,
    text: string,
    personalOnly = false,
  ): true | undefined {
    if (closed) return;
    const choice = forwards.select(target, connection, text);
    if (choice && loadPage(target, choice, text, undefined, personalOnly)) return true;
  }
  async function openAgent(
    target: Target,
    connection: number,
    agent: string,
    params: BrowserOpenParams,
    signal: AbortSignal,
  ): Promise<BrowserOpenResult> {
    const { session, generation, url, page: id } = params;
    if (target.session !== session || !browserOpenInput.safeParse({ url }).success)
      throw new BrowserReadError("not_allowed");
    if (closed || signal.aborted) throw new BrowserReadError();
    const address = new URL(url);
    const automatic = address.hostname === "localhost";
    const old = live.get(key(target, id));
    if (automatic && old?.agentPage?.generation === generation && old.choice.serverOrigin)
      address.hostname = new URL(old.choice.serverOrigin).hostname;
    const choice = await forwards.selectAgent(target, connection, address.href, signal);
    if (!choice) throw new BrowserReadError();
    const page: AgentPage = { id, agent, generation };
    const cancel = () => {
      const row = live.get(key(target, id));
      if (row?.agentPage === page) end(row, "empty");
    };
    try {
      if (!choice.browser || closed || signal.aborted || !choice.current())
        throw new BrowserReadError();
      signal.addEventListener("abort", cancel, { once: true });
      const result = await new Promise<BrowserOpenResult | "retry">((resolve, failed) => {
        page.opening = { loaded: resolve, failed };
        const row = loadPage(target, choice, url, page);
        if (!row) throw new BrowserReadError();
        if (choice.serverOrigin && automatic)
          row.retryFamily = () => {
            if (!page.opening || row.sharing !== "shared") return;
            page.opening = undefined;
            end(row, "empty", "retry");
            resolve("retry");
            return true;
          };
      });
      if (result !== "retry") return result;
    } catch (error) {
      cancel();
      throw error;
    } finally {
      page.opening = undefined;
      signal.removeEventListener("abort", cancel);
      if (live.get(key(target, id))?.choice !== choice) choice.release?.();
    }
    address.hostname = address.hostname === "[::1]" ? "127.0.0.1" : "[::1]";
    return openAgent(target, connection, agent, { ...params, url: address.href }, signal);
  }
  function loadPage(
    target: Target,
    choice: Choice,
    text: string,
    page?: AgentPage,
    personalOnly = false,
  ) {
    const port = pagePort(choice.url);
    const slots = choice.website ? websites : development;
    if (!choice.website && (port === devPort || port === reservedPort || websitePort(port))) return;
    const id = key(target, page?.id);
    const old = live.get(id);
    if (personalOnly && (old?.sharing === "shared" || old?.sharing === "starting")) return;
    if (page && !old) {
      const others = agentViews(target);
      if (others.some((row) => row.agentPage?.generation === page.generation))
        throw new BrowserReadError("browser_not_shared");
      const active = others.find((row) => row.sharing === "shared");
      if (active) end(active, "empty");
    }
    const automatic = choice.url.hostname === "localhost";
    const keepIPv6 =
      automatic &&
      page &&
      old &&
      old.agentPage?.generation === page.generation &&
      old.choice.url.hostname === "[::1]";
    if (automatic) choice.url.hostname = keepIPv6 ? "[::1]" : "127.0.0.1";
    const retry = (): true | undefined => {
      if (page && (!page.opening || live.get(id)?.sharing !== "shared")) return;
      const url = new URL(choice.url);
      url.hostname = keepIPv6 ? "127.0.0.1" : "[::1]";
      if (loadPage(target, { ...choice, url }, text, page, personalOnly)) return true;
    };
    if (old) {
      if (
        page &&
        (old.agentPage?.generation !== page.generation ||
          old.agentPage.agent !== page.agent ||
          old.sharing !== "shared")
      )
        throw new BrowserReadError("browser_not_shared");
      if (
        current(old) &&
        old.wc &&
        old.choice.website === choice.website &&
        (choice.website || old.choice.url.origin === choice.url.origin) &&
        old.choice.serverOrigin === choice.serverOrigin
      ) {
        old.agentPage = page;
        old.action?.cancel();
        navigate(old, choice.url.href, text);
        if (automatic) old.retryFamily = retry;
        return old;
      }
      if (page && old.agentPage) {
        old.agentPage = { ...old.agentPage, opening: undefined };
        end(old, "empty", "retry");
      } else end(old, "empty");
    }
    if (
      live.size >= maxViews ||
      (slots.length === maxViews && !slots.some((s) => !s.busy && !s.broken))
    ) {
      if (page) throw new BrowserReadError("limit_reached");
      if (personalOnly) return;
      const oldest = live.values().next().value;
      if (oldest) end(oldest, "evicted");
    }
    let slot: Slot | undefined;
    try {
      slot = acquire(slots);
    } catch {
      return;
    }
    if (!slot) return;
    slot.busy = true;
    const saved = choice.preview ? previews.get(tabKey(target, page?.id)) : undefined;
    if (!page)
      for (const [previous, notice] of ended)
        if (notice.machine === target.machine && notice.session === target.session)
          ended.delete(previous);
    const row: View = {
      target,
      agentPage: page,
      choice,
      preview: choice.preview ? (saved?.preview ?? { size: null, scheme: "app" }) : undefined,
      scheme: saved?.scheme,
      slot,
      view: ++serial,
      load: 0,
      state: "loading",
      address: "",
      title: "",
      retire: () => end(row, "offline"),
    };
    live.set(id, row);
    choice.signal.addEventListener("abort", row.retire, { once: true });
    start(row, choice.url.href, text);
    if (automatic) row.retryFamily = retry;
    if (page) {
      share(row, page.agent, true);
      if (!row.withdraw) {
        end(row, "failed");
        return;
      }
    }
    const proxy = choice.website
      ? undefined
      : (listener ??= sink().then((active) => {
          reservedPort = active.port;
          return active;
        }));
    slot.ready = slot.ready
      .then(async (ok) => {
        if (!ok) throw Error("Unavailable");
        if (!current(row)) return true;
        if (proxy) {
          const active = await proxy;
          if (!current(row)) return true;
          if (port === active.port) throw Error("Reserved");
          await pin(slot.partition, choice.url.origin, active.port);
        } else {
          const stop = await websiteNetwork(
            slot.partition,
            () => current(row),
            (host, port, reason) => {
              if (!current(row) || !row.pending) return;
              const pending = new URL(row.pending);
              if (
                (pending.hostname !== host && pending.hostname !== "[" + host + "]") ||
                pagePort(pending) !== port
              )
                return;
              if (reason === "blocked") row.denied = true;
              else row.refused = true;
            },
          );
          if (!current(row)) stop();
          else row.stopNetwork = stop;
        }
        if (current(row)) await attach(row);
        return true;
      })
      .catch(() => {
        end(row, "failed");
        return !slot.broken;
      });
    return row;
  }
  async function request(input: unknown) {
    if (closed || !input || typeof input !== "object") return;
    const data = input as Record<string, unknown>;
    const { action, view, load, rect, connection, text } = data;
    const count = Object.keys(data).length;
    if (action === "bindings" && count === 2) {
      bindings = shortcuts(data.bindings);
      return;
    }
    if (!targetValid(input)) return;
    const { machine, route, session } = input;
    const target = { machine, route, session };
    sync();
    const agents = agentViews(target);
    if (action === "agentPage" && count === 4)
      return agents.length > 1 ? agents.map(snapshot) : agents[0] && snapshot(agents[0]);
    const page = agents.find((other) => other.view === view)?.agentPage?.id;
    const id = key(target, page);
    const row = live.get(id);
    if ((action === "status" || action === "peek") && count === 4) {
      if (action === "status") forwards.watch(target);
      return row ? snapshot(row) : ended.get(id);
    }
    if (action === "website") {
      if (count !== 6 || !positive(connection)) return;
      const url = websiteAddress(data.url);
      if (!url) return;
      const choice = forwards.website(target, connection, url);
      if (choice?.website && choice.current() && loadPage(target, choice, url.href)) return true;
      return;
    }
    if (
      (action === "load" || action === "loadPersonal") &&
      count === 6 &&
      positive(connection) &&
      bounded(text)
    ) {
      if (action === "loadPersonal" && !row && live.size === maxViews) return "limit_reached";
      return open(target, connection, text, action === "loadPersonal");
    }
    if (action === "closeTab" && count === 4) {
      const tab = tabKey(target);
      if (
        !row &&
        !agents.length &&
        [...live.values()].some((other) => tabKey(other.target) === tab)
      )
        return;
      previews.delete(tab);
      if (row) end(row, "empty", "person");
      for (const agent of agents) end(agent, "empty", "person");
      ended.delete(id);
      return;
    }
    if (action === "dismiss" && !row && count === 6) {
      const previous = ended.get(id);
      if (previous && previous.view === view && previous.load === load) {
        ended.delete(id);
        previews.delete(tabKey(target));
      }
      return;
    }
    if (action === "preview") {
      if (!row?.preview || !row.wc || row.view !== view || row.load !== load || count !== 8) return;
      const parsed = browserPreview.safeParse(data.preview);
      if (!parsed.success || (data.app !== "light" && data.app !== "dark")) return;
      const next = parsed.data;
      const scheme = next.scheme === "app" ? data.app : next.scheme;
      if (
        row.preview.size?.width !== next.size?.width ||
        row.preview.size?.height !== next.size?.height
      ) {
        row.film?.finish("person");
        if (!next.size) row.wc.disableDeviceEmulation();
        row.scale = undefined;
      }
      previews.set(tabKey(target, page), { preview: next, scheme });
      row.preview = next;
      if (row.scheme !== scheme) {
        row.scheme = scheme;
        void showScheme(row.wc, scheme).catch(() => {
          if (current(row) && row.scheme === scheme) end(row, "failed");
        });
      }
      row.placement?.update();
      send(row);
      return;
    }
    if (action === "stopFilm") {
      if (row && row.view === view && count === 6) row.film?.finish("person");
      return;
    }
    if (action === "share" || action === "unshare") {
      if (!row || row.view !== view || !positive(load)) return;
      if (action === "unshare") {
        if (count !== 6 || !row.withdraw) return;
        if (row.agentPage) {
          const closed = row.withdraw("retained");
          if (closed) row.agentPage.closed = closed;
        } else row.withdraw();
        return;
      }
      const agent = agentIdSchema.safeParse(data.agent);
      if (!row.choice.website && !row.agentPage && row.load === load && agent.success) {
        if (count === 7) share(row, agent.data);
        if (count === 8 && data.actions === true) share(row, agent.data, true);
      }
      return;
    }
    if (action === "find") {
      if (
        !row ||
        row.view !== view ||
        row.load !== load ||
        count !== 8 ||
        typeof text !== "string" ||
        text.length > 4096
      )
        return;
      const { direction } = data;
      if (direction !== "start" && direction !== "next" && direction !== "previous") return;
      if (!text) return stopFind(row);
      const wc = row.wc;
      if (
        !wc ||
        row.state === "loading" ||
        !allowed(row, row.address) ||
        !allowed(row, wc.getURL())
      )
        return;
      row.search?.finish();
      const request = wc.findInPage(text, {
        findNext: direction === "start",
        forward: direction !== "previous",
      });
      return new Promise<{ current: number; total: number } | undefined>((finish) => {
        row.search = { request, finish };
      });
    }
    if (action === "picture" || action === "point" || action === "mark") {
      if (
        !row ||
        !row.wc ||
        row.view !== view ||
        row.load !== load ||
        row.state !== "loaded" ||
        count !== (action === "picture" ? 6 : 8)
      )
        return;
      const wc = row.wc;
      const address = row.address;
      const valid = () =>
        current(row) &&
        row.load === load &&
        row.state === "loaded" &&
        !wc.isDestroyed() &&
        wc.getURL() === address &&
        allowed(row, address);
      if (!valid() || (action === "picture" && !readable(row))) return;
      try {
        if (action === "mark") {
          const { token } = data;
          const parsed = pageMarkCommand.safeParse(data.command);
          if (typeof token !== "string" || !/^[a-f0-9-]{36}$/.test(token) || !parsed.success)
            return;
          const command = parsed.data;
          if (command.kind === "start") {
            if (!row.placement?.visible()) return;
            stopMarking(row);
            row.marking = token;
            if (!row.agentPage) wc.setBackgroundThrottling(false);
          }
          if (row.marking !== token) return;
          if (command.kind === "stop") return stopMarking(row);
          const result = await markPicture(wc, token, command);
          if (valid() && row.marking === token) return result;
          return;
        }
        const result = await (action === "picture" ? picture(wc) : pointedAt(wc, data.x, data.y));
        if (valid()) return result;
      } catch {
        return;
      }
      return;
    }
    if (typeof action !== "string") return;
    if (!["place", "focus", "back", "forward", "reload", "dismiss"].includes(action))
      return forwards.request(input);
    if (!row || row.view !== view || count !== (action === "place" ? 7 : 6)) return;
    if (row.load !== load && !(row.agentPage && action === "dismiss" && positive(load))) return;
    if (action === "dismiss") {
      previews.delete(tabKey(target, page));
      return end(row, "empty", "person");
    }
    if (action === "place") {
      if (!bounds(rect) || row.state === "loading") return row.placement?.place(null);
      if (rect) {
        live.delete(id);
        live.set(id, row);
      }
      row.placement?.place(rect);
      holdFilm(row);
      if (rect) row.action?.placed();
      return;
    }
    if (action === "focus") return row.placement?.focus();
    if (!row.wc || row.state === "loading" || !allowed(row, row.address)) return;
    if (!allowed(row, row.wc.getURL())) return end(row, "failed");
    if (action === "back" || action === "forward" || action === "reload") {
      row.action?.cancel();
      move(row, row.wc, action);
    }
  }
  function move(
    row: View,
    wc: WebContents,
    action: "back" | "forward" | "reload",
    expectLoad?: (url: string) => void,
  ) {
    if (action === "reload") {
      expectLoad?.(row.address);
      start(row, row.address);
      wc.reload();
    } else {
      const offset = action === "back" ? -1 : 1;
      const url = historyAddress(row, offset);
      if (!url) return false;
      expectLoad?.(url);
      wc.navigationHistory.goToOffset(offset);
    }
    return true;
  }
  function clear() {
    for (const row of live.values()) end(row, "empty");
    previews.clear();
    ended.clear();
    bindings = [];
  }
  function close() {
    closed = true;
    clear();
    void listener?.then(
      (s) => s.close(),
      () => {},
    );
  }
  win.webContents.on("did-start-navigation", (e) => {
    if (e.isMainFrame && !e.isSameDocument) clear();
  });
  win.webContents.on("render-process-gone", clear);
  win.webContents.on("destroyed", clear);
  function hide() {
    for (const row of live.values()) {
      if (row.agentPage) continue;
      row.reading?.cancel();
      row.action?.cancel();
      holdFilm(row, true);
    }
  }
  function reveal() {
    for (const row of live.values()) holdFilm(row);
  }
  win.on("hide", hide);
  win.on("minimize", hide);
  win.on("show", reveal);
  win.on("restore", reveal);
  win.on("closed", close);
  return { open, openAgent, sync, usesLocalPort, request, close };
}
