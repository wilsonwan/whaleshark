export const serverChannels = {
  fileAction: "server:file-action",
  fileProgress: "server:file-progress",
  media: "server:media",
  install: "server:install",
  /** Invoke: the page reads the current connection state. */
  getState: "server:get-state",
  /** Invoke: the page sends a request, with a method name, a params object and its options. */
  request: "server:request",
  uploadPart: "server:upload-part",
  upload: "server:upload",
  dropUpload: "server:drop-upload",
  /** Message: the page answers on a transfer that it opened. */
  sendData: "server:send-data",
  /** Message: the page asks for an attempt now. */
  retry: "server:retry",
  /** Message: the preload acknowledges a count of events it has passed to the page. */
  acknowledge: "server:acknowledge",
  /** To the page: the connection state changed. */
  stateChanged: "server:state-changed",
  /** To the page: an event from the server. */
  event: "server:event",
} as const;

export const machinesChannels = {
  list: "machines:list",
  changed: "machines:changed",
  save: "machines:save",
  remove: "machines:remove",
  connect: "machines:connect",
  disconnect: "machines:disconnect",
  retry: "machines:retry",
  choose: "machines:choose",
  chosen: "machines:chosen",
  describe: "machines:describe",
  reached: "machines:reached",
  trustedWay: "machines:trusted-way",
  check: "machines:check",
  keyCommand: "machines:key-command",
  storeProblem: "machines:store-problem",
  device: "machines:device",
  join: "machines:join",
  cancelJoin: "machines:cancelJoin",
  setHubWay: "machines:hub-way",
} as const;

export const microphoneDeniedChannel = "microphone:denied";
export const openLogsChannel = "logs:open";
export const releaseNotesChannel = "release-notes:read";

export type WindowsServerMode = "windows" | "wsl";

export const windowsServerChannels = {
  selected: "windows-server:selected",
  choose: "windows-server:choose",
} as const;

export interface Startup {
  windowsServer?: WindowsServerMode;
  update?: boolean;
  platform?: "linux" | "windows";
  localServer?: boolean;
  sandboxOff?: boolean;
  instance: { kind: "default" } | { kind: "other"; label: string };
  app: { version: string };
  carriedServer?: { version: string };
  packaged: boolean;
  sshMultiplexing?: boolean;
  /** The server of this computer runs in a Linux system of Windows. */
  linux?: boolean;
}

export const startupSwitch = "--whaleshark-startup=";

export const promptChannels = {
  changed: "prompts:changed",
  answer: "prompts:answer",
  cancel: "prompts:cancel",
  open: "prompts:open",
} as const;

export const setupChannels = {
  jobs: "setup:jobs",
  action: "setup:action",
  progress: "setup:progress",
} as const;

export const linuxChannels = {
  state: "linux:state",
  changed: "linux:changed",
  choose: "linux:choose",
  /** Invoke: the person picks or drops a Windows folder, and the page gets the path Linux has for it. */
  folder: "linux:folder",
  /** The person agreed to put Linux on this computer. */
  setUp: "linux:set-up",
  /** Invoke: restarts Windows, and answers whether it does. */
  restartWindows: "linux:restart-windows",
} as const;

/** Phones on the way to the server in Linux, through this Windows computer. */
export const linuxPhonesChannels = {
  state: "linux-phones:state",
  changed: "linux-phones:changed",
  /** Invoke: what Windows needs from the person first. */
  needs: "linux-phones:needs",
  /** Invoke: opens the way for a code. Windows may ask for permission. */
  prepare: "linux-phones:prepare",
  /** The code is no longer shown. */
  done: "linux-phones:done",
  /** Invoke: lets phones in again after an update. Windows asks for permission. */
  renew: "linux-phones:renew",
  later: "linux-phones:later",
  /** Invoke: takes back what the person agreed to for a kind of network. Windows asks. */
  stopAllowing: "linux-phones:stop-allowing",
} as const;

/** Staying open while the window is closed. */
export const backgroundChannels = {
  state: "background:state",
  changed: "background:changed",
  /** Invoke: turns it on or off, and answers what did not work. */
  set: "background:set",
  /** The window was closed and the app goes on. */
  closed: "background:closed",
} as const;

export const mcpSignInChannels = {
  start: "mcp-sign-in:start",
  cancel: "mcp-sign-in:cancel",
  progress: "mcp-sign-in:progress",
} as const;

export const browserChannels = {
  request: "browser:request",
  changed: "browser:changed",
  view: "browser:view",
} as const;
