import { watchSavedSettings } from "../saved-settings";
import { commandBindings, nativeCommand } from "../commands/native";
import { plainText } from "../git/paths";
import { getLayout, subscribeLayout, updateLayout, withTools } from "../layout/layout";
import type { SessionSource } from "../sessions";
import {
  getToolsTab,
  selectToolsTab,
  showToolsTab,
  subscribeToolsTab,
  type ToolsTab,
} from "../shell/tools-tab";
import type { TimelineItem } from "../timeline/model";
import type { DesktopPages, PageKey, PageStatus, PageWords } from "./desktop";
import { echoMs, ReplyHeight } from "./reply-height";
import { Surface } from "./surface";
import { hasTurn, leaveTurns, takeTurn } from "./turns";

interface Summary {
  page: string;
  title: string;
  rev?: number;
  removed: boolean;
  version?: number;
  versions?: number;
}

export type Place = "reply" | "beside" | "full";

export interface Visual extends Summary {
  /** The earlier version the person looks at. Without it, the newest shows. */
  earlier?: number;
  /** The title of the newest version, while `title` is that of the version that shows. */
  newestTitle: string;
  /** Why going back to an earlier version did not work. */
  problem?: string;
  goingBack?: boolean;
  /** The tab it has in the side panel while it is beside the conversation. */
  value: ToolsTab;
  used: number;
  key?: PageKey;
  status: PageStatus | { state: "idle" | "loading" };
  beside: boolean;
  surface?: Surface;
  selection?: PageWords;
  /** Whether the page has been measured since it loaded. */
  shown: boolean;
  height: ReplyHeight;
  timer?: ReturnType<typeof setTimeout>;
  places: Partial<Record<Place, HTMLElement>>;
  /** The visual's place in the reply, while that is near the screen. */
  near?: Element;
}

export interface Full {
  visual: Visual;
  /** Where the visual was, for it to grow out of. */
  from: DOMRect | null;
  /** Whether it is on its way back there. */
  closing: boolean;
  afterClose?: (() => void) | undefined;
  /** Shown in the review of a proof, which has a dialog of its own. */
  isReviewed?: true;
}

/** The most pages that run at once, wherever they show. */
export const maxLive = 6;
/** The most visuals beside the conversation, so that some may always run in the reply. */
export const maxBeside = 4;
/** The place a page gets before its height is known, in CSS pixels. */
const firstHeight = 240;
/** How long scrolling must rest before visuals start or stop, in milliseconds. */
const rankMs = 80;

/** How long a page gets to lay itself out in the reply before it shows, in milliseconds. */
const readyMs = 60;

export const visualName = (title: string) => "Visual: " + plainText(title);

/** Which of its versions a visual shows, counted from the oldest one that is kept. */
export function placeOfVersion({ version = 1, versions = 1, earlier = version }: Visual) {
  return { place: earlier - (version - versions), versions };
}

const live = (visual: Visual) =>
  visual.status.state === "loading" || visual.status.state === "ready";
const failed = (visual: Visual) =>
  ["stopped", "blocked", "unresponsive", "unsafe"].includes(visual.status.state) ||
  (visual.status.state === "error" && visual.status.code !== "page_removed");

function fromCentre(element: Element) {
  const { top, bottom } = element.getBoundingClientRect();
  return Math.abs((top + bottom) / 2 - window.innerHeight / 2);
}

let serial = 0;

/** The visuals of one session: which of them run, and where each one shows. */
export class Visuals {
  readonly machine: string;
  readonly session: string;
  readonly desktop?: DesktopPages;
  selected: ToolsTab | null = null;
  full: Full | null = null;
  #visuals = new Map<string, Visual>();
  #beside: Visual[] = [];
  #listeners = new Set<() => void>();
  #version = 0;
  #used = 0;
  #ranking: ReturnType<typeof setTimeout> | undefined;
  #attached = false;
  #source: SessionSource | undefined;
  /** Whether the side panel was opened only to show a visual. */
  #openedPanel = false;
  /** Whether its visuals stand still while those of another conversation run. */
  isWaiting = false;
  isVisible = true;
  private readonly raw: string;
  constructor(machine: string, session: string, desktop?: DesktopPages, raw = session) {
    this.raw = raw;
    this.machine = machine;
    this.session = session;
    this.desktop = desktop;
  }
  snapshot = () => this.#version;
  besides = () => this.#beside;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  #publish() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
  #placeOf(visual: Visual): Place {
    if (this.full?.visual === visual) return "full";
    return visual.beside ? "beside" : "reply";
  }
  #settlePlace(visual: Visual) {
    visual.surface?.move(visual.places[this.#placeOf(visual)]);
  }
  /** Moves a visual, and gives the page the room of its new place. */
  #moved(visual: Visual) {
    visual.selection = undefined;
    this.#settlePlace(visual);
    if (visual.key) this.desktop?.whole(visual.key, this.#placeOf(visual) !== "reply");
    if (this.#placeOf(visual) === "reply") this.#remeasureSoon(visual);
    this.#rankSoon();
  }
  #release(visual: Visual) {
    if (visual.key) this.desktop?.close(visual.key);
    visual.key = undefined;
    visual.selection = undefined;
    visual.surface?.remove();
    visual.surface = undefined;
    visual.shown = false;
    clearTimeout(visual.timer);
  }
  #reset(visual: Visual) {
    this.#release(visual);
    visual.status = { state: visual.removed ? "removed" : "idle" };
  }
  dismissSelection(visual: Visual) {
    visual.selection = undefined;
    this.#publish();
  }
  get(page: string) {
    return this.#visuals.get(page);
  }
  /** Notes a visual the conversation holds. Gives the one object that stands for it. */
  hold(summary: Summary): Visual {
    const held = this.#visuals.get(summary.page);
    if (held) return held;
    const visual: Visual = {
      ...summary,
      newestTitle: summary.title,
      value: `page:${JSON.stringify([this.machine, this.session, summary.page])}`,
      used: 0,
      status: { state: summary.removed ? "removed" : "idle" },
      beside: false,
      shown: false,
      height: new ReplyHeight(firstHeight),
      places: {},
    };
    this.#visuals.set(summary.page, visual);
    return visual;
  }
  /** Tells where a visual can show. Call the result before that place leaves the document. */
  enter(visual: Visual, place: Place, element: HTMLElement) {
    visual.places[place] = element;
    this.#settlePlace(visual);
    return () => {
      if (visual.places[place] === element) visual.places[place] = undefined;
      visual.surface?.leave(element);
    };
  }
  /** Tells whether a visual's place in the reply is near the screen. */
  near(visual: Visual, element: Element | undefined) {
    visual.near = element;
    this.#rankSoon();
  }
  rankSoon = () => this.#rankSoon();
  /** Tells whether the person can see the conversation, and not only what covers it. */
  see(isVisible: boolean) {
    if (this.isVisible === isVisible) return;
    this.isVisible = isVisible;
    this.#rankSoon();
  }
  #takeTurn() {
    takeTurn(this);
    if (!this.isWaiting) return;
    this.isWaiting = false;
    this.#rankSoon();
  }
  giveWay() {
    for (const visual of this.#visuals.values()) if (live(visual)) this.#reset(visual);
    this.isWaiting = true;
    this.#publish();
    this.#rankSoon();
  }
  #rankSoon() {
    clearTimeout(this.#ranking);
    if (this.#attached) this.#ranking = setTimeout(() => this.#rank(), rankMs);
  }
  /** Runs the visuals closest to the middle of the screen, and lets the others go. */
  #rank() {
    const all = [...this.#visuals.values()];
    const kept = all.filter((visual) => this.#placeOf(visual) !== "reply" && !visual.removed);
    const wanted = all
      .filter(
        (visual) =>
          visual.near &&
          this.#placeOf(visual) === "reply" &&
          !failed(visual) &&
          (live(visual) || visual.status.state === "idle"),
      )
      .map((visual) => ({ visual, distance: fromCentre(visual.near!) }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, Math.max(0, maxLive - kept.length))
      .map(({ visual }) => visual);
    const waits = !hasTurn(this, kept.length + wanted.length > 0);
    const running = new Set(waits ? [] : [...kept, ...wanted]);
    let changed = this.isWaiting !== waits;
    this.isWaiting = waits;
    for (const visual of all)
      if (live(visual) && !running.has(visual)) {
        this.#reset(visual);
        changed = true;
      }
    if (changed) this.#publish();
    for (const visual of running) if (visual.status.state === "idle") this.load(visual);
  }
  load(visual: Visual) {
    if (!this.desktop || visual.removed) return;
    this.#takeTurn();
    this.#release(visual);
    const { machine } = this;
    const session = this.raw;
    const { page, rev, earlier: version } = visual;
    visual.key = { machine, session, page, load: ++serial, rev, version };
    visual.status = { state: "loading" };
    this.desktop.open(visual.key);
    this.desktop.whole(visual.key, this.#placeOf(visual) !== "reply");
    this.#publish();
  }
  #measured(visual: Visual) {
    clearTimeout(visual.timer);
    visual.shown = true;
    visual.height.measured(visual.height.content, performance.now());
    if (visual.height.unsettled)
      visual.timer = setTimeout(() => {
        visual.height.rested(performance.now());
        this.#publish();
      }, echoMs);
  }
  /** Takes the last height known, unless the page tells a new one first. */
  #remeasureSoon(visual: Visual, wait = echoMs) {
    clearTimeout(visual.timer);
    visual.timer = setTimeout(() => {
      this.#measured(visual);
      this.#publish();
    }, wait);
  }
  show(summary: Summary) {
    if (summary.removed) return;
    const visual = this.hold(summary);
    if (summary.rev !== undefined) this.#update(visual, summary, true);
    else {
      if (visual.version === undefined) {
        visual.version = summary.version;
        visual.versions = summary.versions;
      }
      visual.newestTitle = summary.title;
      if (visual.earlier === undefined) visual.title = summary.title;
      if (
        visual.removed ||
        visual.status.state === "removed" ||
        (visual.status.state === "error" && visual.status.code === "page_removed")
      ) {
        visual.removed = false;
        visual.rev = undefined;
        this.#reset(visual);
      }
    }
    this.openBeside(visual);
  }
  openBeside(visual: Visual) {
    if (this.full?.visual === visual) this.full = null;
    if (!visual.beside) {
      if (this.#beside.length === maxBeside)
        this.bringBack(this.#beside.reduce((a, b) => (a.used < b.used ? a : b)));
      visual.beside = true;
      this.#beside = [...this.#beside, visual];
    }
    visual.used = ++this.#used;
    if (!getLayout().state.tools) this.#openedPanel = true;
    this.#moved(visual);
    this.#publish();
    showToolsTab(visual.value);
    this.#keepFocus(visual);
  }
  bringBack(visual: Visual) {
    if (!visual.beside) return;
    visual.beside = false;
    this.#beside = this.#beside.filter((other) => other !== visual);
    if (this.selected === visual.value) selectToolsTab(this.#beside.at(-1)?.value ?? "git");
    this.#moved(visual);
    this.#publish();
    this.#keepFocus(visual);
    if (this.#beside.length || !this.#openedPanel) return;
    this.#openedPanel = false;
    updateLayout((state) => withTools(state, false));
  }
  openFull(visual: Visual) {
    const from = visual.places[this.#placeOf(visual)]?.getBoundingClientRect() ?? null;
    this.full = { visual, from, closing: false };
    this.#takeTurn();
    this.#moved(visual);
    this.#publish();
  }
  /** Gives a visual the room of the review of a proof, until the function returned is called. */
  review(visual: Visual) {
    this.full = { visual, from: null, closing: false, isReviewed: true };
    this.#takeTurn();
    this.#moved(visual);
    this.#publish();
    return () => {
      if (!this.full?.isReviewed || this.full.visual !== visual) return;
      this.full = null;
      this.#moved(visual);
      this.#publish();
    };
  }
  leaveFull(afterClose?: () => void) {
    if (!this.full || this.full.closing || this.full.isReviewed) return;
    this.full = { ...this.full, closing: true, afterClose };
    this.#publish();
  }
  closeFull() {
    if (!this.full) return;
    const { visual, afterClose } = this.full;
    this.full = null;
    this.#moved(visual);
    this.#publish();
    setTimeout(afterClose ?? (() => this.#focusControls(visual)));
  }
  /** Where a full screen visual goes back to. */
  home(visual: Visual) {
    return visual.places[visual.beside ? "beside" : "reply"]?.getBoundingClientRect() ?? null;
  }
  reconcile(visual: Visual, item: Summary) {
    const previous = visual.rev;
    this.#update(visual, item, true);
    if (visual.rev !== previous) this.#publish();
  }
  #update(visual: Visual, item: Summary, snapshot: boolean) {
    if (item.rev === undefined || item.rev <= (visual.rev ?? 0)) return;
    const firstSnapshot = snapshot && visual.rev === undefined;
    const { version: newest } = visual;
    const shown = visual.earlier;
    visual.newestTitle = item.title;
    visual.rev = item.rev;
    visual.removed = item.removed;
    visual.version = item.version;
    visual.versions = item.versions;
    this.#keepToVersions(visual);
    if (visual.earlier === undefined) this.#rename(visual, item.title);
    if (firstSnapshot && failed(visual) && !item.removed) return;
    const sameVersion =
      visual.earlier === undefined
        ? shown === undefined && newest === item.version && (newest !== undefined || firstSnapshot)
        : visual.earlier === shown;
    if (sameVersion && !item.removed && live(visual)) return;
    this.#reset(visual);
    this.#rankSoon();
  }
  #rename(visual: Visual, title: string) {
    visual.title = title;
    visual.surface?.rename(visualName(title));
  }
  /** Moves on from a version that is not kept any more, to the oldest one that is. */
  #keepToVersions(visual: Visual) {
    const { version = 1, versions = 1, earlier } = visual;
    if (earlier === undefined) return;
    const oldest = version - versions + 1;
    if (visual.removed || oldest >= version) visual.earlier = undefined;
    else visual.earlier = Math.max(earlier, oldest);
  }
  /** Shows the version before or after the one that shows. */
  step(visual: Visual, by: -1 | 1) {
    const { version } = visual;
    const { place, versions } = placeOfVersion(visual);
    if (version === undefined || place + by < 1 || place + by > versions) return;
    const next = (visual.earlier ?? version) + by;
    visual.earlier = next === version ? undefined : next;
    visual.problem = undefined;
    if (visual.earlier === undefined) this.#rename(visual, visual.newestTitle);
    this.load(visual);
  }
  /** Makes the earlier version that shows the newest. The page keeps running, as it is the same. */
  async goBack(visual: Visual) {
    const { earlier } = visual;
    if (earlier === undefined || !this.#source || visual.goingBack) return;
    visual.goingBack = true;
    visual.problem = undefined;
    this.#publish();
    const outcome = await this.#source.restorePage(this.session, visual.page, earlier);
    visual.goingBack = false;
    if (outcome.ok) {
      const { title, version, versions } = outcome.value;
      if ((visual.version ?? 0) <= (version ?? 0)) {
        visual.newestTitle = title;
        visual.version = version;
        visual.versions = versions;
        if (visual.earlier === earlier) visual.earlier = undefined;
      }
    } else visual.problem = outcome.failure.message;
    this.#publish();
  }
  #changed(item: TimelineItem, snapshot = false) {
    if (item.kind !== "page") return;
    const visual = this.#visuals.get(item.page);
    if (visual) this.#update(visual, item, snapshot);
  }
  resume() {
    for (const visual of this.#visuals.values()) {
      if (visual.status.state !== "offline") continue;
      this.#reset(visual);
      this.#rankSoon();
    }
  }
  /** Follows the tools pane, which a visual can move to. */
  #followPane() {
    if (this.#beside.some((visual) => visual.value === this.selected))
      selectToolsTab(this.selected!);
    const unselect = subscribeToolsTab(() => {
      this.selected = getToolsTab();
      const visual = this.#beside.find((other) => other.value === this.selected);
      if (visual) visual.used = ++this.#used;
    });
    let panel = getLayout().state.tools;
    const unlayout = subscribeLayout(() => {
      const shown = getLayout().state.tools;
      const closed = panel && !shown;
      panel = shown;
      if (!closed) return;
      this.#openedPanel = false;
      for (const visual of this.#beside) this.bringBack(visual);
    });
    return () => {
      unlayout();
      unselect();
    };
  }
  /** Follows the session. Only the page of a session has the tools pane beside it. */
  attach(source: SessionSource, hasPane = true) {
    this.#attached = true;
    this.#source = source;
    const leavePane = hasPane ? this.#followPane() : undefined;
    const unwatch = source.subscribeTimeline(this.session, {
      item: (item) => {
        this.#changed(item);
        this.#publish();
      },
      reload: (page) => {
        const items = new Map(
          page.items.flatMap((item) => (item.kind === "page" ? [[item.page, item]] : [])),
        );
        for (const visual of this.#visuals.values()) {
          const item = items.get(visual.page);
          const waits = failed(visual) && visual.status.state !== "error";
          const current =
            visual.status.state === "ready" &&
            (!item || item.rev === visual.rev || visual.earlier !== undefined);
          if (!waits && !current) {
            visual.rev = undefined;
            visual.removed = false;
            this.#reset(visual);
          }
          if (item) this.#update(visual, item, true);
        }
        this.#rankSoon();
        this.#publish();
      },
    });
    let registered = commandBindings();
    const stopKeys = watchSavedSettings(["keyboard.shortcuts"], () => {
      registered = commandBindings();
      this.desktop?.shortcuts(registered);
    });
    this.desktop?.shortcuts(registered);
    const unlisten = this.desktop?.onChange((event) => {
      const visual = [...this.#visuals.values()].find((v) => v.key?.load === event.load);
      if (!visual) return;
      switch (event.state) {
        case "selection":
          if (visual.status.state !== "ready" || (!visual.selection && !event.words)) return;
          visual.selection = event.words ?? undefined;
          break;
        case "shortcut":
          if (event.shortcut === "escape") {
            if (this.full?.visual === visual) this.leaveFull();
            else this.#focusControls(visual);
          } else {
            const combo = registered[event.shortcut];
            if (combo) nativeCommand(combo, visual.surface?.element);
          }
          return;
        case "attach":
          visual.surface = new Surface(event.url, visualName(visual.title));
          this.#settlePlace(visual);
          return;
        case "height":
          visual.height.content = event.height;
          if (this.#placeOf(visual) === "reply") this.#measured(visual);
          else visual.shown = true;
          break;
        case "ready":
          visual.status = event;
          if (event.title !== undefined) this.#rename(visual, event.title);
          visual.height.content = event.height;
          this.#remeasureSoon(visual, event.height ? readyMs : echoMs);
          break;
        case "evicted":
          this.#reset(visual);
          this.#rankSoon();
          break;
        case "offline":
        case "removed":
        case "unsafe":
        case "stopped":
        case "blocked":
        case "unresponsive":
        case "error":
          this.#release(visual);
          visual.status = event;
          if (
            visual.earlier !== undefined &&
            event.state === "error" &&
            event.code === "not_found"
          ) {
            visual.earlier = undefined;
            this.#rename(visual, visual.newestTitle);
            this.load(visual);
          }
      }
      this.#publish();
    });
    this.#rankSoon();
    return () => {
      this.#attached = false;
      this.#source = undefined;
      clearTimeout(this.#ranking);
      unwatch();
      leavePane?.();
      stopKeys();
      unlisten?.();
      this.full = null;
      for (const visual of this.#visuals.values()) {
        if (failed(visual) && visual.status.state !== "error") this.#release(visual);
        else {
          visual.removed = false;
          this.#reset(visual);
        }
      }
      this.isWaiting = false;
      this.#publish();
      leaveTurns(this);
      if (hasPane) selectToolsTab("git");
    };
  }
  /** Takes the focus out of a page and gives it to the app's own buttons for it. */
  #focusControls(visual: Visual) {
    visual.places[this.#placeOf(visual)]
      ?.closest("[data-visual]")
      ?.querySelector<HTMLElement>("[data-visual-controls] button")
      ?.focus();
  }
  /**
    Moves the focus along with a visual when the button that moved it is gone. The tools pane takes
    a few frames before anything in it can have the focus.
  */
  #keepFocus(visual: Visual, frames = 10) {
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      this.#focusControls(visual);
      if (frames > 1) this.#keepFocus(visual, frames - 1);
    });
  }
}
