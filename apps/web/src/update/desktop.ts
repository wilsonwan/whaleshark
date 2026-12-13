import { parseVersion, compareVersions } from "@whaleshark/protocol";

export type Activity = "dictation" | "upload";
export interface DesktopUpdate {
  state(): Promise<UpdateState | undefined>;
  onChange(listener: (state: UpdateState) => void): () => void;
  check(): void;
  later(version: string, offerId: number): void;
  download(version: string, offerId: number): void;
  cancel(): void;
  setAutomatic(on: boolean): void;
  busy(kind: Activity, on: boolean): boolean;
}

export const failures = {
  offline: "Could not check: no connection",
  unreadable: "Could not check: the release could not be read",
  unsigned: "Could not check: the release is not signed by the project's key",
  checksum: "The download did not match the release's signed checksum. Nothing was changed.",
  exists: "There is already a file with this version's name beside Whaleshark.",
  download: "Could not finish the update. Nothing was changed.",
};

export interface UpdateState {
  revision: number;
  automatic: boolean;
  canDownload: boolean;
  kind:
    | "idle"
    | "checking"
    | "available"
    | "waiting"
    | "downloading"
    | "verifying"
    | "ready"
    | "failed";
  version?: string;
  offerId?: number;
  dismissed?: true;
  received?: number;
  total?: number;
  checked?: number;
  result?: "current" | "available" | "failed";
  reason?: keyof typeof failures;
  problem?: "storage" | "interrupted";
}

function version(value: unknown) {
  if (typeof value !== "string" || value.length > 11 || value === "0.0.0") return;
  const parsed = parseVersion(value);
  if (
    parsed &&
    parsed.build === undefined &&
    !parsed.prerelease.length &&
    [parsed.major, parsed.minor, parsed.patch].every((part) => part.length <= 3)
  )
    return parsed;
}

function nonnegative(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

const fields = new Set([
  "revision",
  "automatic",
  "canDownload",
  "kind",
  "version",
  "offerId",
  "dismissed",
  "received",
  "total",
  "checked",
  "result",
  "reason",
  "problem",
]);

function valid(
  value: unknown,
  linux: boolean,
  running: NonNullable<ReturnType<typeof version>>,
): value is UpdateState {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.has(key))
  )
    return false;
  const {
    revision,
    automatic,
    canDownload,
    kind,
    version: name,
    offerId,
    dismissed,
    received,
    total,
    checked,
    result,
    reason,
    problem,
  } = value as UpdateState;
  if (
    !nonnegative(revision) ||
    (dismissed !== undefined &&
      (dismissed !== true ||
        result !== "available" ||
        (kind !== "failed" && kind !== "available"))) ||
    typeof automatic !== "boolean" ||
    typeof canDownload !== "boolean" ||
    (linux && !canDownload) ||
    (problem !== undefined && problem !== "storage" && problem !== "interrupted") ||
    (reason !== undefined && (typeof reason !== "string" || !Object.hasOwn(failures, reason))) ||
    (kind === "failed") !== (reason !== undefined) ||
    (result === undefined
      ? checked !== undefined
      : !nonnegative(checked) || checked > 8640000000000000)
  )
    return false;
  if (kind === "downloading") {
    const limit = (linux ? 256 : 160) * 1024 * 1024;
    if (
      !nonnegative(received) ||
      received > limit ||
      (total !== undefined && (!nonnegative(total) || !total || total > limit || received > total))
    )
      return false;
  } else if (received !== undefined || total !== undefined) return false;
  if (result === "available") {
    const offered = version(name);
    if (!offered || compareVersions(offered, running) <= 0 || !nonnegative(offerId) || !offerId)
      return false;
    if (kind === "available") return true;
    if (!canDownload) return false;
    if (kind === "failed")
      return reason === "checksum" || reason === "exists" || reason === "download";
    return kind === "waiting" || kind === "downloading" || kind === "verifying" || kind === "ready";
  }
  if (name !== undefined || offerId !== undefined) return false;
  if (kind === "failed")
    return (
      result === "failed" &&
      (reason === "offline" || reason === "unreadable" || reason === "unsigned")
    );
  if (kind === "checking") return result === undefined;
  return kind === "idle" && (result === undefined || result === "current");
}

export function readUpdate(
  value: unknown,
  platform?: string,
  app?: string,
): DesktopUpdate | undefined {
  const running = version(app);
  if (
    !running ||
    (platform !== "windows" && platform !== "linux") ||
    !value ||
    typeof value !== "object"
  )
    return;
  const raw = value as DesktopUpdate;
  for (const key of [
    "state",
    "onChange",
    "check",
    "download",
    "later",
    "cancel",
    "setAutomatic",
    "busy",
  ] as const)
    if (typeof raw[key] !== "function") return;
  const read = (state: unknown) =>
    valid(state, platform === "linux", running) ? state : undefined;
  async function invoke(action: () => unknown) {
    try {
      await action();
    } catch {
      return;
    }
  }
  return {
    async state() {
      try {
        return read(await raw.state());
      } catch {
        return;
      }
    },
    onChange(listener) {
      let active = true;
      let revision = -1;
      const off = raw.onChange((value) => {
        const state = read(value);
        if (active && state && state.revision > revision) {
          revision = state.revision;
          listener(state);
        }
      });
      return () => {
        active = false;
        if (typeof off === "function") off();
      };
    },
    check: () => void invoke(() => raw.check()),
    cancel: () => void invoke(() => raw.cancel()),
    setAutomatic: (on) => void invoke(() => raw.setAutomatic(on)),
    later: (name, id) => void invoke(() => raw.later(name, id)),
    download: (name, id) => void invoke(() => raw.download(name, id)),
    busy(kind, on) {
      try {
        return raw.busy(kind, on) === true;
      } catch {
        return false;
      }
    },
  };
}
