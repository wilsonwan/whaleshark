import { parseVersion } from "@whaleshark/protocol";
import { readMachines, type DesktopMachines } from "../machines/interface";
import { readServer, type DesktopServer } from "./server";

/*
  The one place the web app reads the desktop interface. The desktop preload exposes it on
  window as `whaleshark`. In a plain browser it is missing, and so is any part the web app
  cannot use: every part is checked here, once, at start.
*/

/** The desktop window's own controls. */
export interface DesktopWindow {
  minimise(): void;
  /** Maximises the window, or restores it when it is maximised. */
  toggleMaximise(): void;
  close(): void;
  isMaximised(): Promise<boolean>;
  /** Calls the listener whenever the window is maximised or restored. Returns an unsubscribe. */
  onMaximisedChange(listener: (maximised: boolean) => void): () => void;
}

export interface Desktop {
  instance?: { kind: "default" } | { kind: "other"; label: string };
  app?: { version: string };
  carriedServer?: { version: string };
  /** Missing in a plain browser, or when the desktop interface lacks a part. */
  window?: DesktopWindow;
  /** Speaks to the chosen machine's server. */
  server?: DesktopServer;
  machines?: DesktopMachines;
  setup?: DesktopSetup;
  prompts?: DesktopPrompts;
}

const windowMethods = [
  "minimise",
  "toggleMaximise",
  "close",
  "isMaximised",
  "onMaximisedChange",
] as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function readWindow(value: unknown): DesktopWindow | undefined {
  const source = record(value);
  if (!source) return undefined;
  const methods: Record<string, unknown> = {};
  for (const name of windowMethods) {
    const method = source[name];
    if (typeof method !== "function") return undefined;
    methods[name] = method;
  }
  const raw = methods as unknown as DesktopWindow;
  return {
    minimise: () => raw.minimise(),
    toggleMaximise: () => raw.toggleMaximise(),
    close: () => raw.close(),
    isMaximised: async () => (await raw.isMaximised()) === true,
    onMaximisedChange: (listener) => {
      const unsubscribe: unknown = raw.onMaximisedChange((maximised) =>
        listener(maximised === true),
      );
      return () => {
        if (typeof unsubscribe === "function") unsubscribe();
      };
    },
  };
}

function readInstance(value: unknown): Desktop["instance"] {
  const instance = record(value);
  if (instance?.kind === "default") return { kind: "default" };
  if (
    instance?.kind === "other" &&
    typeof instance.label === "string" &&
    /^[A-Za-z0-9._-]{1,40}$/.test(instance.label)
  )
    return { kind: "other", label: instance.label };
}

function readVersion(value: unknown) {
  const version = record(value)?.version;
  if (typeof version === "string" && version.length <= 64 && parseVersion(version))
    return { version };
}

/** Reads the object the preload exposes. Anything missing or malformed is left out. */
export function readDesktop(source: unknown): Desktop {
  const desktop = record(source);
  const part = <T>(read: (value: unknown) => T | undefined, name: string): T | undefined => {
    try {
      return read(desktop?.[name]);
    } catch {
      return undefined;
    }
  };
  const window = part(readWindow, "window");
  const instance = part(readInstance, "instance");
  const app = part(readVersion, "app");
  const carriedServer =
    instance?.kind === "default" ? part(readVersion, "carriedServer") : undefined;
  const server = part((value) => readServer(value, !!carriedServer), "server");
  const prompts = part(readPrompts, "prompts");
  const machines = part(readMachines, "machines");
  const setup = part(readSetup, "setup");
  return {
    ...(instance ? { instance } : {}),
    ...(app ? { app } : {}),
    ...(carriedServer ? { carriedServer } : {}),
    ...(window ? { window } : {}),
    ...(server ? { server } : {}),
    ...(prompts ? { prompts } : {}),
    ...(machines ? { machines } : {}),
    ...(setup ? { setup } : {}),
  };
}

/** The desktop interface, read once when the app starts. */
export const startupDesktop: Desktop = readDesktop(
  (globalThis as { whaleshark?: unknown }).whaleshark,
);

export type Prompt = { id: string; machine: string; text: string } & (
  | { kind: "password" | "passphrase" | "question" | "information" | "confirm" }
  | { kind: "host-key"; keyType: string; fingerprint: string }
  | { kind: "tailscale"; address: string }
);

export interface DesktopPrompts {
  onPrompt(listener: (prompt: Prompt | null) => void): () => void;
  answer(machine: string, id: string, value: string): void;
  cancel(machine: string, id: string): void;
  openInBrowser(machine: string, id: string): void;
}

function readPrompt(value: unknown): Prompt | null {
  const source = record(value);
  if (!source) return null;
  const { id, machine, kind, text, fingerprint, keyType, address } = source;
  if (
    typeof id !== "string" ||
    !/^[a-f0-9]{32}$/.test(id) ||
    typeof machine !== "string" ||
    !/^[a-f0-9]{12}$/.test(machine) ||
    typeof text !== "string" ||
    !text ||
    new TextEncoder().encode(text).length > 4096
  )
    return null;
  const base = { id, machine, text };
  switch (kind) {
    case "password":
    case "passphrase":
    case "question":
    case "information":
    case "confirm":
      return { ...base, kind };
    case "host-key":
      if (
        typeof fingerprint !== "string" ||
        !/^(?:SHA256:[A-Za-z0-9+/]{43}|MD5:(?:[a-f0-9]{2}:){15}[a-f0-9]{2})$/.test(fingerprint) ||
        typeof keyType !== "string" ||
        !keyType ||
        (!text.includes(`${keyType} key fingerprint is ${fingerprint}`) &&
          !text.includes(`${keyType} key fingerprint is: ${fingerprint}`))
      )
        return null;
      return { ...base, kind, fingerprint, keyType };
    case "tailscale":
      if (
        typeof address !== "string" ||
        address !== text ||
        new TextEncoder().encode(address).length > 512 ||
        !/^https:\/\/login\.tailscale\.com(?:[/?#]|$)/.test(address) ||
        /[\\\p{Cc}\s]/u.test(address)
      )
        return null;
      return { ...base, kind, address };
    default:
      return null;
  }
}

function readPrompts(value: unknown): DesktopPrompts | undefined {
  const source = record(value);
  if (!source) return;
  const { onPrompt, answer, cancel, openInBrowser } = source;
  if (
    typeof onPrompt !== "function" ||
    typeof answer !== "function" ||
    typeof cancel !== "function" ||
    typeof openInBrowser !== "function"
  )
    return;
  return {
    onPrompt(listener) {
      const off: unknown = onPrompt((value: unknown) => listener(readPrompt(value)));
      return () => {
        if (typeof off === "function") off();
      };
    },
    answer: (machine, id, value) => answer(machine, id, value),
    cancel: (machine, id) => cancel(machine, id),
    openInBrowser: (machine, id) => openInBrowser(machine, id),
  };
}

export interface SetupReport {
  current: string | null;
  previous?: string;
  version?: string;
  size?: number;
  unsupported?: string;
  missing?: string;
  system?: {
    os: string;
    arch: string;
    libc: string;
    systemd: boolean;
    linger: "yes" | "no" | "unknown";
    free: number;
    fetch: "curl" | "wget" | "none";
    tools: string[];
  };
}
export interface RollbackPreview {
  from: string;
  to: string;
  restoresBackupFrom: string | null;
}
export type SetupReply = ({ ok: true; message?: string } | { ok: false; message: string }) & {
  report?: SetupReport;
  preview?: RollbackPreview;
};
export const stepNames = {
  probe: "Checking the machine",
  space: "Checking free space",
  download: "Downloading",
  verify: "Verifying the download",
  unpack: "Unpacking",
  install: "Installing",
  cleanup: "Cleaning up",
  update: "Updating",
  rollbackPreview: "Checking the previous version",
  rollback: "Rolling back",
  enableLinger: "Turning on lingering",
};
export type Progress = { machine: string; step: keyof typeof stepNames; waiting?: boolean };
export interface DesktopSetup {
  probe(machine: string, automatic?: "background"): Promise<SetupReply>;
  install(machine: string): Promise<SetupReply>;
  update(machine: string, when: "now" | "idle", confirmedAnyway?: boolean): Promise<SetupReply>;
  cancelUpdate(machine: string): Promise<SetupReply>;
  rollbackPreview(machine: string): Promise<SetupReply>;
  rollback(machine: string): Promise<SetupReply>;
  enableLinger(machine: string): Promise<SetupReply>;
  onProgress(listener: (progress: Progress) => void): () => void;
}

function validVersion(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && !!parseVersion(value);
}
function textField(value: unknown, max = 4000): value is string {
  return (
    typeof value === "string" && value.length <= max && !/\p{Cc}/u.test(value.replaceAll("\n", ""))
  );
}
function validReport(value: unknown): value is SetupReport {
  const info = record(value);
  if (
    !info ||
    (info.current !== null && !validVersion(info.current)) ||
    (info.previous !== undefined && !validVersion(info.previous)) ||
    (info.version !== undefined && !validVersion(info.version)) ||
    (info.size !== undefined &&
      (!Number.isSafeInteger(info.size) ||
        Number(info.size) < 1 ||
        Number(info.size) > 160 * 1024 * 1024)) ||
    (info.unsupported !== undefined && !textField(info.unsupported)) ||
    (info.missing !== undefined && !textField(info.missing))
  )
    return false;
  if (info.system === undefined) return true;
  const system = record(info.system);
  return (
    !!system &&
    textField(system.os, 256) &&
    textField(system.arch, 256) &&
    textField(system.libc, 256) &&
    typeof system.systemd === "boolean" &&
    (system.linger === "yes" || system.linger === "no" || system.linger === "unknown") &&
    (system.fetch === "curl" || system.fetch === "wget" || system.fetch === "none") &&
    Array.isArray(system.tools) &&
    system.tools.length <= 3 &&
    system.tools.every((tool) => tool === "sha256sum" || tool === "tar" || tool === "gzip") &&
    Number.isSafeInteger(system.free) &&
    Number(system.free) >= 0
  );
}
function validPreview(value: unknown): value is RollbackPreview {
  const data = record(value);
  return (
    !!data &&
    validVersion(data.from) &&
    validVersion(data.to) &&
    (data.restoresBackupFrom === null ||
      (typeof data.restoresBackupFrom === "string" &&
        /^\d{8}T\d{6}Z$/.test(data.restoresBackupFrom)))
  );
}

function readSetup(value: unknown): DesktopSetup | undefined {
  const source = record(value);
  if (
    !source ||
    ![
      "probe",
      "install",
      "update",
      "cancelUpdate",
      "rollbackPreview",
      "rollback",
      "enableLinger",
      "onProgress",
    ].every((k) => typeof source[k] === "function")
  )
    return;
  const raw = source as unknown as DesktopSetup;
  const bad: SetupReply = { ok: false, message: "Could not read the server setup reply." };
  const call = async (
    action: Exclude<keyof DesktopSetup, "onProgress">,
    args: unknown[],
  ): Promise<SetupReply> => {
    try {
      const reply = record(await Reflect.apply(raw[action], raw, args));
      if (
        !reply ||
        typeof reply.ok !== "boolean" ||
        ((reply.ok === false || reply.message !== undefined) && !textField(reply.message)) ||
        (reply.report !== undefined && !validReport(reply.report)) ||
        (reply.preview !== undefined && !validPreview(reply.preview)) ||
        (reply.ok && action === "probe" && !reply.report) ||
        (reply.ok && action === "rollbackPreview" && !reply.preview)
      )
        return bad;
      return reply as SetupReply;
    } catch {
      return bad;
    }
  };
  return {
    probe: (...args) => call("probe", args),
    install: (...args) => call("install", args),
    update: (...args) => call("update", args),
    cancelUpdate: (...args) => call("cancelUpdate", args),
    rollbackPreview: (...args) => call("rollbackPreview", args),
    rollback: (...args) => call("rollback", args),
    enableLinger: (...args) => call("enableLinger", args),
    onProgress(listener) {
      try {
        const off = raw.onProgress((event) => {
          if (
            event &&
            typeof event.machine === "string" &&
            /^(local|[a-f0-9]{12})$/.test(event.machine) &&
            typeof event.step === "string" &&
            Object.hasOwn(stepNames, event.step) &&
            (event.waiting === undefined || typeof event.waiting === "boolean")
          )
            listener(event);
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
