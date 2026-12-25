import type { PeerState } from "./peer-line.ts";

export const inWindows =
  "A computer in the Linux of a Windows computer cannot take work from others yet.";
export const otherHome =
  "This server does not use its account's own home folder, so it cannot take work from others.";

/** Why this computer cannot use the one called `name` now, for a person. */
export function peerProblem(state: PeerState, name: string): string | undefined {
  switch (state) {
    case "new":
    case "open":
      return undefined;
    case "gone":
    case "refused":
      return `${name} does not take work from this computer now.`;
    case "not-running":
      return `Whaleshark is not running on ${name}. Start it there.`;
    case "busy":
      return `${name} is busy with this computer. It tries again by itself.`;
    case "no-program":
      return "The SSH programs are missing on this computer. Install the OpenSSH client here.";
    case "other-key":
      return `Another computer answered in place of ${name}. If ${name} was set up again, connect to it with your app first.`;
    case "blocked":
      return `The SSH server of ${name} takes no new connections for a moment. It tries again by itself.`;
    case "tailscale-check":
      return `Tailscale SSH on ${name} wants a person to confirm this computer in a browser. Change "check" to "accept" in the SSH rules of your tailnet, or run tailscale set --ssh=false on ${name}.`;
    case "tailscale-refused":
      return `Tailscale SSH on ${name} does not let this computer in. Allow it in the SSH rules of your tailnet, or run tailscale set --ssh=false on ${name}.`;
    case "old":
    case "failed":
      return `${name} gave no proper answer. Update Whaleshark on both computers.`;
    case "unreachable":
      return `${name} is away. It tries again by itself.`;
  }
}
