/** The IPC channels of the desktop interface's window part. The preload and the main process share them. */
export const windowChannels = {
  minimise: "window:minimise",
  toggleMaximise: "window:toggle-maximise",
  close: "window:close",
  isMaximised: "window:is-maximised",
  maximisedChanged: "window:maximised-changed",
} as const;
