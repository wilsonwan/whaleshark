import { callable } from "../desktop/callable";
import {
  browserPreview,
  websiteAddress,
  pageMarkCommand,
  pageMarkResult,
  type PageMarkCommand,
  type PageMarkResult,
  type BrowserPreview,
  agentIdSchema,
  entityIdSchema,
  forwardingDisabledMessage,
} from "@whaleshark/protocol";

export const reasons = {
  offline: "Connect to forward a port.",
  "needs-person": "This computer needs you. Open Settings, then Connections.",
  syncing: "Waiting for this connection’s directory and forwarding settings.",
  archived: "An archived session cannot forward ports.",
  update: "The server is too old to forward ports from Windows.",
  forwarding_disabled: forwardingDisabledMessage,
  bind: "Could not listen on a port on this computer.",
  connect_failed: "Could not connect to the port over this connection.",
  limit_reached: "Too many connections. Try again when one closes.",
  timed_out: "The connection to the port timed out.",
  invalid_params: "The server refused the port.",
};
export const limits = {
  session: "This session already has 8 forwards.",
  machine: "This connection already has 16 forwards.",
  app: "This app already has 64 forwards.",
};

export interface Target {
  machine: string;
  session: string;
  route: number;
}
export interface Row {
  id: number;
  remote: number;
  family?: 4 | 6;
  local: number | null;
  state: "starting" | "open" | "failed" | "waiting";
  reason: keyof typeof reasons | null;
  generation: number | null;
}
export interface Snapshot extends Target {
  name: string;
  windows: boolean;
  revision: number;
  connection: number | null;
  reason: keyof typeof reasons | null;
  limit: keyof typeof limits | null;
  rows: Row[];
}
export type Action =
  | { action: "create"; remote: number; family?: 4 | 6; connection: number }
  | { action: "open"; id: number; generation: number }
  | { action: "retry"; id: number; connection: number }
  | { action: "close"; id: number };

export interface DesktopBrowser {
  pane?: Pane;
  list(target: Target): Promise<Snapshot | undefined>;
  act(target: Target, action: Action): Promise<number | undefined>;
  onChange(listener: (revision: number) => void): () => void;
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function port(value: unknown) {
  return positive(value) && value <= 65535;
}
function valid(target: Target) {
  return (
    typeof target.machine === "string" &&
    /^(?:local|[a-f0-9]{12})$/.test(target.machine) &&
    positive(target.route) &&
    entityIdSchema.safeParse(target.session).success &&
    Object.keys(target).length === 3
  );
}
function actionValid(action: Action) {
  const n = Object.keys(action).length;
  switch (action.action) {
    case "create":
      return (
        n === (action.family === 4 || action.family === 6 ? 4 : 3) &&
        positive(action.connection) &&
        port(action.remote)
      );
    case "retry":
      return n === 3 && positive(action.id) && positive(action.connection);
    case "open":
      return n === 3 && positive(action.id) && positive(action.generation);
    case "close":
      return n === 2 && positive(action.id);
    default:
      return false;
  }
}
function validRow(row: Row) {
  if (
    !row ||
    Object.keys(row).length !== (row.family === 4 || row.family === 6 ? 7 : 6) ||
    !positive(row.id) ||
    !port(row.remote) ||
    (row.local !== null && (!port(row.local) || row.local < 1024))
  )
    return false;
  if (row.state === "open")
    return (
      positive(row.generation) &&
      row.local !== null &&
      (row.reason === null ||
        row.reason === "connect_failed" ||
        row.reason === "limit_reached" ||
        row.reason === "timed_out" ||
        row.reason === "invalid_params")
    );
  if (row.generation !== null) return false;
  if (row.state === "failed")
    return row.reason === "bind" || row.reason === "update" || row.reason === "forwarding_disabled";
  return (row.state === "starting" || row.state === "waiting") && row.reason === null;
}

function snapshot(value: unknown, target: Target): value is Snapshot {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 10) return false;
  const data = value as Snapshot;
  const { rows, name, reason, limit, connection } = data;
  return (
    data.machine === target.machine &&
    data.route === target.route &&
    data.session === target.session &&
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 128 &&
    Array.from(name).length <= 64 &&
    !/\p{Cc}/u.test(name) &&
    typeof data.windows === "boolean" &&
    positive(data.revision) &&
    (connection === null
      ? reason === "offline" || reason === "needs-person"
      : positive(connection) &&
        (reason === null ||
          reason === "archived" ||
          reason === "syncing" ||
          (data.windows && (reason === "update" || reason === "forwarding_disabled")))) &&
    (limit === null || (typeof limit === "string" && Object.hasOwn(limits, limit))) &&
    Array.isArray(rows) &&
    rows.length <= 8 &&
    rows.every(validRow) &&
    rows.every((row) => !reason || (row.state !== "open" && row.state !== "starting")) &&
    new Set(rows.map((row) => row.id)).size === rows.length &&
    new Set(rows.map((row) => (row.family ? row.family + "/" + row.remote : row.remote))).size ===
      rows.length
  );
}

export function readBrowser(value: unknown, websites = false): DesktopBrowser | undefined {
  if (!value || typeof value !== "object") return;
  const { request, onChange, onView } = value as Record<string, unknown>;
  if (!callable(request) || !callable(onChange)) return;
  return {
    pane: callable(onView) ? readPane(request, onView, websites) : undefined,
    async list(target) {
      try {
        if (!valid(target)) return;
        const data: unknown = await request({ ...target, action: "list" });
        if (snapshot(data, target)) return data;
      } catch {
        return;
      }
    },
    async act(target, action) {
      try {
        if (!valid(target) || !actionValid(action)) return;
        const id: unknown = await request({ ...target, ...action });
        if (positive(id) && (action.action === "create" || action.id === id)) return id;
      } catch {
        return;
      }
    },
    onChange(listener) {
      try {
        const off: unknown = onChange((revision: unknown) => {
          if (positive(revision)) listener(revision);
        });
        return () => {
          if (callable(off)) off();
        };
      } catch {
        return () => {};
      }
    },
  };
}

export const forwardingNotice =
  "Any program on this computer, including one running under another account, can use the port while it is open. There is no sign-in on the listener.";

export const windowsNotice =
  "The server on that computer opens the port itself, so SSH rules there that forbid port forwarding do not stop it.";

export const messages = {
  empty: "Choose a dev server.",
  loading: "Loading…",
  loaded: "Loaded",
  failed: "Failed to load the dev server.",
  unavailable: "Browser unavailable.",
  offline: "Offline. Waiting for the connection.",
  evicted: "Evicted. Choose a server to open it again.",
  blocked: "This pane opens only the selected dev server.",
  login: "This server requires sign-in. The browser cannot sign in.",
  certificate:
    "The browser could not verify the server certificate or supply a client certificate.",
  timeout: "The server did not load within 30 seconds.",
};
export interface View extends Target {
  website?: true;
  original?: string;
  refused?: true;
  agentPage?: string;
  preview?: BrowserPreview;
  scale?: number;
  scheme?: "light" | "dark";
  state: keyof typeof messages;
  view: number;
  load: number;
  title: string;
  address: string;
  attempted?: string;
  back: boolean;
  forward: boolean;
  find?: true;
  shortcut?: number | "escape";
  actions?: true;
  sharing?: "starting" | "shared" | "stopped" | "failed";
  /** The agent films the page. */
  filming?: true;
  pointing?: true;
  liveMarks?: true;
}
type Control = "stopFilm" | "focus" | "dismiss" | "reload" | "back" | "forward";
type Rect = Pick<DOMRect, "x" | "y" | "width" | "height">;
export type Direction = "start" | "next" | "previous";
export interface Hits {
  current: number;
  total: number;
}
export interface PageElement extends Rect {
  role: string;
  selector: string;
  text: string;
}
interface Pane {
  find?: (view: View, text: string, direction: Direction) => Promise<Hits | undefined>;
  closeTab(target: Target): void;
  preview(view: View, preview: BrowserPreview, app: "light" | "dark"): void;
  mark?(
    this: void,
    view: View,
    token: string,
    command: PageMarkCommand,
  ): Promise<PageMarkResult | undefined>;
  picture?(this: void, view: View): Promise<string | undefined>;
  point?(
    this: void,
    view: View,
    x: number,
    y: number,
  ): Promise<PageElement | "changed" | undefined>;
  share(view: View, agent: string | null, actions?: boolean): void;
  watch(
    target: Target,
    bindings: unknown[] | undefined,
    listener: (view: View) => void,
    agent?: boolean,
    onSnapshot?: () => void,
  ): () => void;
  website?(target: Target, connection: number, url: string): Promise<boolean>;
  load(
    target: Target,
    connection: number,
    text: string,
    personalOnly?: boolean,
  ): Promise<boolean | "limit_reached">;
  control(view: View, action: Control): void;
  place(view: View, rect: Rect | null): void;
}
function scope(target: Target) {
  const { machine, session, route } = target;
  if (valid({ machine, session, route })) return { machine, session, route };
}
function validAddress(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4096 && Array.from(value).length <= 2048;
}
function isView(value: unknown, target: Target): value is View {
  if (!value || typeof value !== "object") return false;
  const v = value as View;
  return (
    v.machine === target.machine &&
    v.route === target.route &&
    v.session === target.session &&
    (v.agentPage === undefined ||
      (typeof v.agentPage === "string" && /^[a-f0-9]{32}$/.test(v.agentPage))) &&
    (v.preview === undefined || browserPreview.safeParse(v.preview).success) &&
    (v.scale === undefined || (Number.isFinite(v.scale) && v.scale > 0 && v.scale <= 1)) &&
    (v.scheme === undefined || v.scheme === "light" || v.scheme === "dark") &&
    positive(v.view) &&
    positive(v.load) &&
    typeof v.state === "string" &&
    Object.hasOwn(messages, v.state) &&
    (v.website === undefined || (v.website === true && !v.agentPage && !v.sharing)) &&
    (v.original === undefined || validAddress(v.original)) &&
    (v.refused === undefined || v.refused === true) &&
    validAddress(v.address) &&
    (v.attempted === undefined || validAddress(v.attempted)) &&
    typeof v.title === "string" &&
    v.title.length <= 240 &&
    Array.from(v.title).length <= 120 &&
    (v.find === undefined || v.find === true) &&
    (v.actions === undefined || v.actions === true) &&
    (v.liveMarks === undefined || v.liveMarks === true) &&
    (v.pointing === undefined || v.pointing === true) &&
    (v.filming === undefined || v.filming === true) &&
    (v.sharing === undefined || ["starting", "shared", "failed", "stopped"].includes(v.sharing)) &&
    typeof v.back === "boolean" &&
    typeof v.forward === "boolean" &&
    (v.shortcut === undefined ||
      v.shortcut === "escape" ||
      (Number.isSafeInteger(v.shortcut) && v.shortcut >= 0))
  );
}
function readPane(
  request: (value: unknown) => unknown,
  listen: (fn: (value: unknown) => void) => unknown,
  websites: boolean,
): Pane {
  async function send(value: unknown) {
    try {
      return await request(value);
    } catch {
      return;
    }
  }
  function control(v: View, action: Control | "place", rect?: Rect | null) {
    const target = scope(v);
    if (!target || !isView(v, target)) return;
    void send({
      ...target,
      action,
      view: v.view,
      load: v.load,
      ...(action === "place" && { rect }),
    });
  }
  const subscribers = new Set<(value: unknown) => void>();
  const pendingAgentSnapshots = new Map<string, Promise<unknown>>();
  function agentSnapshot(target: Target) {
    const key = JSON.stringify(target);
    const waiting = pendingAgentSnapshots.get(key);
    if (waiting) return waiting;
    const answer = send({ ...target, action: "agentPage" }).finally(() =>
      pendingAgentSnapshots.delete(key),
    );
    pendingAgentSnapshots.set(key, answer);
    return answer;
  }
  let off: unknown;
  return {
    async find(v, text, direction) {
      const target = scope(v);
      if (!target || !isView(v, target) || !v.find || text.length > 4096) return;
      const result = await send({
        ...target,
        view: v.view,
        load: v.load,
        action: "find",
        text,
        direction,
      });
      if (!result || typeof result !== "object") return;
      const { current, total } = result as Hits;
      if (
        (current === 0 || positive(current)) &&
        (total === 0 || positive(total)) &&
        current <= total
      )
        return { current, total };
    },
    closeTab(target) {
      if (valid(target)) void send({ ...target, action: "closeTab" });
    },
    preview(v, preview, app) {
      const target = scope(v);
      if (target && isView(v, target) && v.preview && browserPreview.safeParse(preview).success)
        void send({ ...target, action: "preview", view: v.view, load: v.load, preview, app });
    },
    async mark(v, token, command) {
      const target = scope(v);
      if (
        !target ||
        !isView(v, target) ||
        !v.pointing ||
        !v.liveMarks ||
        v.state !== "loaded" ||
        !/^[a-f0-9-]{36}$/.test(token) ||
        !pageMarkCommand.safeParse(command).success
      )
        return;
      const answer = await send({
        ...target,
        view: v.view,
        load: v.load,
        action: "mark",
        token,
        command,
      });
      const result = pageMarkResult.safeParse(answer);
      if (result.success) return result.data;
    },
    async picture(v) {
      const target = scope(v);
      if (!target || !v.pointing || v.state !== "loaded") return;
      const frame = await send({ ...target, view: v.view, load: v.load, action: "picture" });
      if (
        typeof frame === "string" &&
        frame.length <= 32000000 &&
        /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(frame)
      )
        return frame;
    },
    async point(v, x, y) {
      const target = scope(v);
      if (!target || !v.pointing || v.state !== "loaded" || !(x >= 0 && x <= 1 && y >= 0 && y <= 1))
        return;
      const hit = (await send({ ...target, view: v.view, load: v.load, action: "point", x, y })) as
        | PageElement
        | "changed"
        | undefined;
      if (hit === "changed") return hit;
      if (
        hit &&
        [hit.x, hit.y, hit.width, hit.height].every(Number.isFinite) &&
        hit.x >= 0 &&
        hit.y >= 0 &&
        hit.width > 0 &&
        hit.height > 0 &&
        hit.x + hit.width <= 1 &&
        hit.y + hit.height <= 1 &&
        typeof hit.selector === "string" &&
        hit.selector.length <= 512 &&
        typeof hit.role === "string" &&
        hit.role.length <= 64 &&
        typeof hit.text === "string" &&
        hit.text.length <= 240
      )
        return hit;
    },
    share(v, agent, actions) {
      const target = scope(v);
      if (
        !target ||
        !isView(v, target) ||
        v.website ||
        (agent !== null && (v.agentPage !== undefined || !agentIdSchema.safeParse(agent).success))
      )
        return;
      void send({
        ...target,
        view: v.view,
        load: v.load,
        ...(agent === null
          ? { action: "unshare" }
          : { action: "share", agent, ...(actions && { actions: true }) }),
      });
    },
    watch(target, bindings, listener, agent = false, onSnapshot) {
      let active = true;
      const latest = new Map<string | undefined, number>();
      const address = scope(target);
      if (!address) return () => {};
      const deliver = (value: unknown, initial = false) => {
        if (
          active &&
          isView(value, target) &&
          !!value.agentPage === agent &&
          (initial
            ? !latest.has(value.agentPage)
            : value.load >= (latest.get(value.agentPage) ?? 0))
        ) {
          latest.set(value.agentPage, value.load);
          listener(value);
        }
      };
      try {
        if (!subscribers.size)
          off = listen((value) => {
            for (const subscriber of subscribers) subscriber(value);
          });
        subscribers.add(deliver);
      } catch {
        return () => {};
      }
      if (bindings) void send({ action: "bindings", bindings });
      const snapshot = agent
        ? agentSnapshot(address)
        : send({ ...address, action: bindings ? "status" : "peek" });
      void snapshot.then((value) => {
        if (agent && Array.isArray(value)) {
          for (const page of value) deliver(page, true);
        } else deliver(value, true);
        if (active) onSnapshot?.();
      });
      return () => {
        active = false;
        subscribers.delete(deliver);
        if (!subscribers.size && callable(off)) off();
      };
    },
    website: websites
      ? async (target, connection, url) => {
          if (!scope(target) || !positive(connection) || !websiteAddress(url)) return false;
          return (await send({ ...scope(target), action: "website", connection, url })) === true;
        }
      : undefined,
    async load(target, connection, text, personalOnly) {
      if (!scope(target) || !positive(connection) || !validAddress(text)) return false;
      const result = await send({
        ...scope(target),
        action: personalOnly ? "loadPersonal" : "load",
        connection,
        text,
      });
      if (personalOnly && result === "limit_reached") return "limit_reached";
      return result === true;
    },
    control,
    place(v, rect) {
      if (rect && ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) rect = null;
      control(v, "place", rect);
    },
  };
}
