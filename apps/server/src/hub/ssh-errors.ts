const maxTextBytes = 64 * 1024;

/** Why `ssh` ended without a word of the hub. */
export type SshFailure =
  | "other-key"
  | "refused"
  | "blocked"
  | "tailscale-check"
  | "tailscale-refused"
  | "unreachable";

/** Reads what `ssh` prints about the other side, with the first level of its debug lines. */
export class SshErrors {
  /** Tailscale SSH answers there, in place of the computer's own SSH server. */
  isTailscale = false;
  /** Tailscale SSH waits until a person confirms the connection in a browser. */
  isHeld = false;
  #isBlocked = false;
  #isIn = false;
  #text = "";

  /** Ignores what comes after the sign-in, because the hub can print anything then. */
  push(text: string): void {
    if (this.#isIn) return;
    this.#text = (this.#text + text).slice(-maxTextBytes);
    this.isTailscale ||=
      /^debug1: Remote protocol version \S+, remote software version Tailscale\b/m.test(this.#text);
    this.isHeld ||= this.isTailscale && /requires an additional check/i.test(this.#text);
    // OpenSSH says this from version 9.8 to an address with too many connections that did not sign in.
    this.#isBlocked ||= /banner line \d+: Not allowed at this time/.test(this.#text);
    this.#isIn = /^Authenticated to /m.test(this.#text);
  }

  get failure(): SshFailure {
    if (this.isHeld) return "tailscale-check";
    if (this.#isBlocked) return "blocked";
    const said = this.#text.replace(/^debug1: .*$/gm, "");
    if (/Host key verification failed|HOST IDENTIFICATION|host key type found/.test(said))
      return "other-key";
    if (!/Permission denied/.test(said)) return "unreachable";
    return this.isTailscale ? "tailscale-refused" : "refused";
  }
}
