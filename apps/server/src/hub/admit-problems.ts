import { keyRefused, keysOff, noSsh } from "../phones/problems.ts";

/** How long an app waits before it asks again when the SSH server takes no connections. */
const waitMs = 15_000;

export interface AdmitProblem {
  message: string;
  command?: string;
  waitMs?: number;
}

type Reason =
  | "user"
  | "no-ssh"
  | "blocked"
  | "not-openssh"
  | "no-keyscan"
  | "no-address"
  | "no-keys"
  | "refused";

/** Says why `name` cannot let another computer in, and what helps. */
export const admitProblem =
  (name: string, user: string, home: string, reached = "the hub") =>
  (reason: Reason): AdmitProblem => {
    switch (reason) {
      case "user":
        return { message: `Whaleshark cannot connect to the user name ${user} on ${name}.` };
      case "no-ssh": {
        const { command } = noSsh(name, undefined);
        const message = `No SSH server is running on ${name}, and other computers reach ${reached} over SSH.`;
        return command
          ? { message: `${message} Run this command there, then try again.`, command }
          : { message: `${message} Install and start OpenSSH there, then try again.` };
      }
      case "blocked":
        return {
          message: `The SSH server on ${name} takes no new connections for a moment. Wait a minute, then try again.`,
          waitMs,
        };
      case "not-openssh":
        return {
          message: `The SSH server on ${name} is not OpenSSH, so other computers cannot join.`,
        };
      case "no-keyscan":
        return {
          message: `The ssh-keyscan program is missing on ${name}. Install the OpenSSH client there.`,
        };
      case "no-address":
        return {
          message: `${name} has no address that another computer can reach over SSH. Connect it to your network or to Tailscale, then try again.`,
        };
      case "no-keys":
        return { message: keysOff(name).message };
      case "refused": {
        const { message, command } = keyRefused(name, user, home);
        return {
          message: message.replace("cannot let a phone in", "cannot let other computers join"),
          ...(command && { command }),
        };
      }
    }
  };
