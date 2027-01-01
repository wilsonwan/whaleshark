import { callable } from "./callable";
import type { Bridge } from "../mcp/source";
import { readReleaseNotes, type DesktopReleaseNotes } from "../help/desktop";
import { readUpdate, type DesktopUpdate } from "../update/desktop";
import { readBrowser, type DesktopBrowser } from "../browser/desktop";
import { readNotifications, type DesktopNotifications } from "./notifications";
import { readPages, type DesktopPages } from "../pages/desktop";
import { validReport, validVersion, textField, type SetupReport } from "../machines/setup-report";
export type { SetupReport } from "../machines/setup-report";
import { parseVersion } from "@whaleshark/protocol";
import { readBackground, type DesktopBackground } from "./linux-background";
import { readLinux, type DesktopLinux } from "./linux";
import { readMachines, type DesktopMachines } from "../machines/interface";
import { readQuitKey, type DesktopQuitKey } from "./quit-key";
import { readZoom, type DesktopZoom } from "./zoom";
import { readServers, unavailableServer, type DesktopServer } from "./server";

export interface DesktopWindow {
  restart?(): void;
  onBeforeRestart?(listener: (starting: boolean) => Promise<boolean>): () => void;
  minimise(): void;
  toggleMaximise(): void;
  close(): void;
  cancelClose?(): void;
  isMaximised(): Promise<boolean>;
  /** Calls the listener whenever the window is maximised or restored. Returns an unsubscribe. */
  onMaximisedChange(listener: (maximised: boolean) => void): () => void;
  /** Calls the listener each time the screen locks or the computer goes to sleep. Returns an unsubscribe. */
  onScreenLock?(this: void, listener: () => void): () => void;
}

const platforms = ["linux", "windows", "macos"] as const;
export type DesktopPlatform = (typeof platforms)[number];

export type WindowsServerMode = "windows" | "wsl";

export interface WindowsServer {
  active: WindowsServerMode;
  selected(): Promise<WindowsServerMode>;
  choose(mode: WindowsServerMode): Promise<{ ok: true } | { ok: false; message: string }>;
}

function readWindowsServer(value: unknown): WindowsServer | undefined {
  const { active, selected, choose } = record(value) ?? {};
  if ((active !== "windows" && active !== "wsl") || !callable(selected) || !callable(choose))
    return;
  return {
    active,
    async selected() {
      const mode = await selected();
      if (mode === "windows" || mode === "wsl") return mode;
      throw new Error("Could not read the saved server choice.");
    },
    async choose(mode) {
      const reply = record(
        await Promise.resolve()
          .then(() => choose(mode))
          .catch(() => undefined),
      );
      if (reply?.ok === true) return { ok: true };
      return {
        ok: false,
        message:
          reply?.ok === false && textField(reply.message)
            ? reply.message
            : "Could not save the server choice. Try again.",
      };
    },
  };
}

export interface Desktop {
  fileAction?: (...args: unknown[]) => unknown;
  media?: (...args: unknown[]) => unknown;
  mcpSignIn?: Bridge;
  update?: DesktopUpdate;
  /** The system the app runs on. Missing in a browser. */
  platform?: DesktopPlatform;
  localServer?: boolean;
  droppedPath?: (file: File) => Promise<string>;
  windowsServer?: WindowsServer;
  /** Present when this computer’s server runs in WSL. */
  linux?: DesktopLinux;
  background?: DesktopBackground;
  sandboxOff?: boolean;
  microphoneDenied?: () => Promise<boolean>;
  sshMultiplexing?: boolean;
  instance?: { kind: "default" } | { kind: "other"; label: string };
  app?: { version: string };
  carriedServer?: { version: string };
  /** Missing in a plain browser, or when the desktop interface lacks a part. */
  window?: DesktopWindow;
  zoom?: DesktopZoom;
  quitKey?: DesktopQuitKey;
  server?: DesktopServer;
  machines?: DesktopMachines;
  browser?: DesktopBrowser;
  pages?: DesktopPages;
  notifications?: DesktopNotifications;
  setup?: DesktopSetup;
  prompts?: DesktopPrompts;
  /** The local server's logs folder. `open` gives why it could not open it, or "" once open. */
  logs?: { open(): Promise<string> };
  releaseNotes?: DesktopReleaseNotes;
}

export function backgroundOf(desktop: Desktop) {
  return desktop.background ?? desktop.linux?.background;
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
    ...(callable(source.cancelClose) && { cancelClose: source.cancelClose }),
    ...(callable(source.restart) && { restart: source.restart }),
    ...(callable(source.onBeforeRestart) && {
      onBeforeRestart: source.onBeforeRestart as NonNullable<DesktopWindow["onBeforeRestart"]>,
    }),
    ...(callable(source.onScreenLock) && {
      onScreenLock: (listener: () => void) => {
        const unsubscribe: unknown = (source.onScreenLock as (listener: () => void) => unknown)(
          () => listener(),
        );
        return () => {
          if (callable(unsubscribe)) unsubscribe();
        };
      },
    }),
    minimise: () => raw.minimise(),
    toggleMaximise: () => raw.toggleMaximise(),
    close: () => raw.close(),
    isMaximised: async () => (await raw.isMaximised()) === true,
    onMaximisedChange: (listener) => {
      const unsubscribe: unknown = raw.onMaximisedChange((maximised) =>
        listener(maximised === true),
      );
      return () => {
        if (callable(unsubscribe)) unsubscribe();
      };
    },
  };
}

function readSignIn(value: unknown) {
  const api = value as Partial<Bridge> | undefined;
  if (
    typeof api?.start === "function" &&
    typeof api.cancel === "function" &&
    typeof api.onProgress === "function"
  )
    return api as Bridge;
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
  const zoom = part(readZoom, "zoom");
  const quitKey = part(readQuitKey, "quitKey");
  const instance = part(readInstance, "instance");
  const app = part(readVersion, "app");
  const platform = part((value) => platforms.find((name) => name === value), "platform");
  const localServer = part(
    (value) => (typeof value === "boolean" ? value : undefined),
    "localServer",
  );
  const linux = part(readLinux, "linux");
  const windowsServer = platform === "windows" && part(readWindowsServer, "windowsServer");
  const background =
    (platform === "linux" || platform === "windows") && part(readBackground, "background");
  const path = part((value) => (callable(value) ? value : undefined), "droppedPath");
  const denied = part((value) => (callable(value) ? value : undefined), "microphoneDenied");
  const carriedServer =
    localServer !== false && instance?.kind === "default"
      ? part(readVersion, "carriedServer")
      : undefined;
  const registry = part((value) => readMachines(value, localServer), "machines");
  const servers = part(
    (value) => readServers(value, !!carriedServer, registry, localServer),
    "server",
  );
  const server = localServer === false ? unavailableServer(null) : servers?.server("local");
  const machines = registry && {
    ...registry,
    ...(servers && { list: servers.list, onChange: servers.onChange }),
    server: (id: string) =>
      localServer === false && id === "local"
        ? unavailableServer(null)
        : (servers?.server(id) ?? unavailableServer(id)),
  };
  const update = part((value) => readUpdate(value, platform, app?.version), "update");
  const notifications = part(readNotifications, "notifications");
  const browser = part((value) => readBrowser(value, desktop?.websites === true), "browser");
  const pages = part(readPages, "pages");
  const mcpSignIn = part(readSignIn, "mcpSignIn");
  const prompts = part(readPrompts, "prompts");
  const setup = part(readSetup, "setup");
  const sshMultiplexing = part(
    (value) => (typeof value === "boolean" ? value : undefined),
    "sshMultiplexing",
  );
  const logs = part(readLogs, "logs");
  const releaseNotes = part(readReleaseNotes, "releaseNotes");
  return {
    ...(mcpSignIn && { mcpSignIn }),
    ...(callable(desktop?.fileAction) && { fileAction: desktop.fileAction }),
    ...(callable(desktop?.media) && { media: desktop.media }),
    ...(platform && { platform }),
    ...(path && {
      droppedPath: async (file: File) => {
        const result = await path(file);
        return typeof result === "string" && result.startsWith("/") ? result : "";
      },
    }),
    ...(part((value) => value === true, "sandboxOff") && { sandboxOff: true }),
    ...(localServer === undefined ? {} : { localServer }),
    ...(windowsServer && { windowsServer }),
    ...(linux && { linux }),
    ...(background && { background }),
    ...(platform === "windows" &&
      denied && { microphoneDenied: async () => (await denied()) === true }),
    ...(sshMultiplexing === undefined ? {} : { sshMultiplexing }),
    ...(instance ? { instance } : {}),
    ...(app ? { app } : {}),
    ...(carriedServer ? { carriedServer } : {}),
    ...(window ? { window } : {}),
    ...(zoom && { zoom }),
    ...(quitKey && { quitKey }),
    ...(server ? { server } : {}),
    ...(update && { update }),
    ...(notifications ? { notifications } : {}),
    ...(browser ? { browser } : {}),
    ...(pages ? { pages } : {}),
    ...(prompts ? { prompts } : {}),
    ...(machines ? { machines } : {}),
    ...(setup ? { setup } : {}),
    ...(logs ? { logs } : {}),
    ...(releaseNotes ? { releaseNotes } : {}),
  };
}

function readLogs(value: unknown): Desktop["logs"] {
  const open = record(value)?.open;
  if (!callable(open)) return undefined;
  return {
    open: async () => {
      const failure: unknown = await Promise.resolve()
        .then(() => open())
        .catch(() => undefined);
      return typeof failure === "string" ? failure : "The logs folder could not be opened.";
    },
  };
}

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
  if (!callable(onPrompt) || !callable(answer) || !callable(cancel) || !callable(openInBrowser))
    return;
  return {
    onPrompt(listener) {
      const off: unknown = onPrompt((value: unknown) => listener(readPrompt(value)));
      return () => {
        if (callable(off)) off();
      };
    },
    answer: (machine, id, value) => answer(machine, id, value),
    cancel: (machine, id) => cancel(machine, id),
    openInBrowser: (machine, id) => openInBrowser(machine, id),
  };
}

export interface RollbackPreview {
  from: string;
  to: string;
  restoresBackupFrom: string | null;
}
/** The message of a reply that is `ok` is a warning, or asks to look at the preview again. */
export type SetupReply = ({ ok: true; message?: string } | { ok: false; message: string }) & {
  report?: SetupReport;
  preview?: RollbackPreview;
};
export const stepNames = {
  probe: "Checking the computer",
  space: "Checking free space",
  download: "Downloading",
  verify: "Verifying the download",
  unpack: "Unpacking",
  install: "Installing",
  cleanup: "Cleaning up",
  update: "Updating",
  rollbackPreview: "Checking the previous version",
  rollback: "Rolling back",
  enableLinger: "Setting the server to keep running",
  enableSystemd: "Turning on systemd",
  tools: "Installing what is missing",
};
export type Progress = {
  machine: string;
  step: keyof typeof stepNames;
  /** Set for each step of an install on another computer. */
  installing?: boolean;
  replace?: boolean;
  /** The install has not begun to change that computer. */
  cancellable?: boolean;
  /** What the check before an install found. */
  report?: SetupReport;
};
export interface DesktopSetup {
  jobs(): Promise<Progress[]>;
  resume(machine: string): Promise<SetupReply>;
  probe(machine: string, automatic?: "background"): Promise<SetupReply>;
  /** On another computer, a service that is there already is left alone without `replace`. */
  /** `again` is a repeat by the app itself, which never asks the person to sign in. */
  install(machine: string, how?: "replace" | "again"): Promise<SetupReply>;
  /**
    Updates the server there, or lets it wait for the work there with `now` left out. How that goes
    is told by `MachineSummary.update`.
  */
  update(machine: string, now?: "now"): Promise<SetupReply>;
  /** Lets a waiting update go on at once. */
  hurryUpdate(machine: string, updateId?: string): Promise<SetupReply>;
  cancelUpdate(machine: string, updateId?: string): Promise<SetupReply>;
  /** Whether an update would stop something there now. Undefined when nobody can tell. */
  updateStops(machine: string): Promise<boolean | undefined>;
  cancelInstall(machine: string): Promise<SetupReply>;
  dismissInstall?(machine: string): Promise<SetupReply>;
  rollbackPreview(machine: string): Promise<SetupReply>;
  rollback(machine: string): Promise<SetupReply>;
  enableLinger(machine: string): Promise<SetupReply>;
  onProgress(listener: (progress: Progress) => void): () => void;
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

function validProgress(value: unknown): value is Progress {
  const event = record(value);
  return (
    !!event &&
    typeof event.machine === "string" &&
    /^(local|[a-f0-9]{12})$/.test(event.machine) &&
    typeof event.step === "string" &&
    Object.hasOwn(stepNames, event.step) &&
    [event.installing, event.replace, event.cancellable].every(
      (flag) => flag === undefined || typeof flag === "boolean",
    ) &&
    (event.report === undefined || validReport(event.report))
  );
}

function readSetup(value: unknown): DesktopSetup | undefined {
  const source = record(value);
  if (
    !source ||
    ![
      "jobs",
      "resume",
      "probe",
      "install",
      "update",
      "hurryUpdate",
      "cancelUpdate",
      "updateStops",
      "cancelInstall",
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
    action: Exclude<keyof DesktopSetup, "onProgress" | "jobs">,
    args: unknown[],
  ): Promise<SetupReply & { busy?: boolean }> => {
    try {
      const method = raw[action];
      if (typeof method !== "function") return bad;
      const reply = record(await Reflect.apply(method, raw, args));
      if (
        !reply ||
        typeof reply.ok !== "boolean" ||
        ((reply.ok === false || reply.message !== undefined) && !textField(reply.message)) ||
        (reply.report !== undefined && !validReport(reply.report)) ||
        (reply.preview !== undefined && !validPreview(reply.preview)) ||
        (reply.busy !== undefined && typeof reply.busy !== "boolean") ||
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
    async jobs() {
      try {
        const jobs: unknown = await raw.jobs();
        return Array.isArray(jobs) ? jobs.filter(validProgress) : [];
      } catch {
        return [];
      }
    },
    resume: (...args) => call("resume", args),
    probe: (...args) => call("probe", args),
    install: (...args) => call("install", args),
    update: (...args) => call("update", args),
    hurryUpdate: (...args) => call("hurryUpdate", args),
    cancelUpdate: (...args) => call("cancelUpdate", args),
    updateStops: async (...args) => (await call("updateStops", args)).busy,
    cancelInstall: (...args) => call("cancelInstall", args),
    dismissInstall: (...args) => call("dismissInstall", args),
    rollbackPreview: (...args) => call("rollbackPreview", args),
    rollback: (...args) => call("rollback", args),
    enableLinger: (...args) => call("enableLinger", args),
    onProgress(listener) {
      try {
        const off = raw.onProgress((event) => {
          if (validProgress(event)) listener(event);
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
