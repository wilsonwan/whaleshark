import { entityIdSchema, forwardingDisabledMessage } from "@whaleshark/protocol";

export const reasons = {
  offline: "Connect to this machine to forward a port.",
  "needs-person": "Choose Connect to sign in to this machine.",
  syncing: "Waiting for this machine’s directory and forwarding settings.",
  archived: "An archived session cannot forward ports.",
  update: "Update the server to forward ports from Windows.",
  forwarding_disabled: forwardingDisabledMessage,
  bind: "Could not listen on a port on this computer.",
  connect_failed: "Could not connect to the port on this machine.",
  limit_reached: "Too many connections. Try again when one closes.",
  timed_out: "The connection to the port timed out.",
  invalid_params: "The server refused the port.",
};
export const limits = {
  session: "This session already has 8 forwards.",
  machine: "This machine already has 16 forwards.",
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
  | { action: "create"; remote: number; connection: number }
  | { action: "open"; id: number; generation: number }
  | { action: "retry"; id: number; connection: number }
  | { action: "close"; id: number };

export interface DesktopBrowser {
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
    /^[a-f0-9]{12}$/.test(target.machine) &&
    positive(target.route) &&
    entityIdSchema.safeParse(target.session).success &&
    Object.keys(target).length === 3
  );
}
function actionValid(action: Action) {
  const n = Object.keys(action).length;
  switch (action.action) {
    case "create":
      return n === 3 && positive(action.connection) && port(action.remote);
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
    Object.keys(row).length !== 6 ||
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
    new Set(rows.map((row) => row.remote)).size === rows.length
  );
}

export function readBrowser(value: unknown): DesktopBrowser | undefined {
  if (!value || typeof value !== "object") return;
  const { request, onChange } = value as Record<string, unknown>;
  if (typeof request !== "function" || typeof onChange !== "function") return;
  return {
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
          if (typeof off === "function") off();
        };
      } catch {
        return () => {};
      }
    },
  };
}

export const windowsNotice =
  "The server connects to its own loopback ports. SSH forwarding rules do not govern these connections. Linux SSH forwards are independent.";
