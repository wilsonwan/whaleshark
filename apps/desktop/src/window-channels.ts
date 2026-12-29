export const restartDevExitCode = 73;

export const windowChannels = {
  restart: "window:restart",
  minimise: "window:minimise",
  toggleMaximise: "window:toggle-maximise",
  close: "window:close",
  cancelClose: "window:cancel-close",
  zoom: "window:zoom",
  setZoom: "window:set-zoom",
  isMaximised: "window:is-maximised",
  maximisedChanged: "window:maximised-changed",
  screenLocked: "window:screen-locked",
} as const;

export const quitKeyChannels = { set: "quit-key:set", hint: "quit-key:hint" } as const;
