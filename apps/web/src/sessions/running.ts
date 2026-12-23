import type { Session } from "./model";

/** Whether the agent of a session is running a reply: working, or waiting on the user. */
export const agentRunning = (session: Session) =>
  session.state === "working" || session.state === "needs-you";
