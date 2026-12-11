/** The IPC channels of the desktop interface's server part. The preload and the main process share them. */
export const serverChannels = {
  /** Invoke: the page reads the current connection state. */
  getState: "server:get-state",
  /** Invoke: the page sends a request, with a method name, a params object and its options. */
  request: "server:request",
  /** Message: the page asks for an attempt now. */
  retry: "server:retry",
  /** Message: the preload acknowledges a count of events it has passed to the page. */
  acknowledge: "server:acknowledge",
  /** To the page: the connection state changed. */
  stateChanged: "server:state-changed",
  /** To the page: an event from the server. */
  event: "server:event",
} as const;

/** The IPC channels of the desktop interface's machines part. */
export const machinesChannels = {
  /** Invoke: the page reads the list of machines. */
  list: "machines:list",
  /** To the page: the list or a state changed. */
  changed: "machines:changed",
  /** Invoke: add a connection, or edit one when it has an id. */
  save: "machines:save",
  /** Invoke: remove a connection. */
  remove: "machines:remove",
  /** Message: connect an inactive machine. */
  connect: "machines:connect",
  /** Message: end a machine's link. */
  disconnect: "machines:disconnect",
  /** Message: "Try again" on a machine. */
  retry: "machines:retry",
  /** Message: choose the machine the page shows. */
  choose: "machines:choose",
  /** Invoke: the chosen machine's id. */
  chosen: "machines:chosen",
  /** Invoke: the `ssh -G` view of a machine. */
  describe: "machines:describe",
  /** Invoke: whether the saved connections were set aside at start. */
  storeProblem: "machines:store-problem",
} as const;
