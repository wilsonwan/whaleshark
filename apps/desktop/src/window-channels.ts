export const restartDevExitCode = 73;

export const windowChannels = {
  restart: "window:restart",
  minimise: "window:minimise",
  toggleMaximise: "window:toggle-maximise",
  close: "window:close",
  isMaximised: "window:is-maximised",
  maximisedChanged: "window:maximised-changed",
  screenLocked: "window:screen-locked",
} as const;
