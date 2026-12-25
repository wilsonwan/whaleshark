import type { HubLink, HubState } from "@whaleshark/protocol";
import type { MachineIcon } from "@whaleshark/protocol";
import type { Delivery, Way } from "./courier.ts";
import type { LineState } from "./mcp-line.ts";
import type { ReachState } from "./reach-here.ts";

export const inWindows =
  "Other computers cannot join a hub in the Linux of a Windows computer yet.";
export const otherHome =
  "This server does not use its account's own home folder, so other computers cannot join it.";

/** Why a computer could not hand its notices over, for the page of that computer. */
export function linkProblem(
  delivery: Exclude<Delivery, "taken">,
  addresses: Way["addresses"],
): { message: string } & Pick<HubLink, "command"> {
  switch (delivery) {
    case "gone":
    case "refused":
      return { message: "The hub does not take notices from this computer any more." };
    case "not-running":
      return { message: "Whaleshark is not running on the hub. Start it there." };
    case "busy":
      return { message: "The hub is busy with this computer. It tries again by itself." };
    case "no-program":
      return {
        message: "The SSH programs are missing on this computer. Install the OpenSSH client there.",
      };
    case "other-key":
      return {
        message:
          "The hub answered with another host key than the one your app knows. If it was set up again, connect to it with your app first.",
      };
    case "blocked":
      return {
        message:
          "The SSH server of the hub takes no new connections from this computer for a moment. It tries again by itself.",
      };
    case "tailscale-check":
      return {
        message:
          'Tailscale SSH on the hub wants a person to confirm this computer in a browser, and Whaleshark cannot do that. Change "check" to "accept" for the hub in the SSH rules of your tailnet. Or run tailscale set --ssh=false on the hub, so that its own SSH server answers.',
      };
    case "tailscale-refused":
      return {
        message:
          "Tailscale SSH on the hub does not let this computer in. Allow it in the SSH rules of your tailnet. Or run tailscale set --ssh=false on the hub, so that its own SSH server answers.",
      };
    case "failed":
      return {
        message: "The hub could not take the notices. Update Whaleshark on both computers.",
      };
    case "unreachable": {
      const tried = addresses.map(({ address }) => address).join(", ");
      return {
        message: `This computer cannot reach the hub at ${tried}. Check that the hub is on and that both are in the same network. If they are not, connect both to Tailscale.`,
      };
    }
  }
}

/** Why the MCP servers of the hub are missing on a computer, for its page. */
export function mcpProblem(state: LineState): { message?: string } {
  switch (state) {
    case "new":
    case "open":
      return {};
    case "old":
      return { message: "Update Whaleshark on the hub to use its MCP servers on this computer." };
    case "gone":
    case "refused":
      return { message: "This computer may not use the hub any more." };
    case "failed":
      return { message: "The hub gave no proper answer. Update Whaleshark on both computers." };
    case "unreachable":
      return {
        message: "This computer cannot reach the hub now. It tries again with the next session.",
      };
    default:
      return { message: linkProblem(state, []).message };
  }
}

/** Why devices cannot reach a computer through the hub, for its page. */
export function reachProblem(state: ReachState): { message?: string } {
  switch (state) {
    case "off":
    case "new":
    case "open":
      return {};
    case "no-ssh":
      return {
        message:
          "This computer has no SSH server, so other devices cannot reach it through the hub.",
      };
    case "off-at-hub":
      return { message: "The hub does not lead devices to this computer now." };
    case "old":
      return { message: "Update Whaleshark on the hub to reach this computer through it." };
    case "gone":
    case "refused":
      return { message: "This computer may not use the hub any more." };
    case "failed":
      return { message: "The hub gave no proper answer. Update Whaleshark on both computers." };
    case "unreachable":
      return { message: "This computer cannot reach the hub now. It tries again by itself." };
    default:
      return { message: linkProblem(state, []).message };
  }
}

const likely: Partial<Record<MachineIcon, "on" | "sleeps">> = {
  server: "on",
  cloud: "on",
  "mini-pc": "on",
  board: "on",
  container: "on",
  laptop: "sleeps",
};

/** Whether a computer stays on, as far as its kind tells. The Linux of Windows ends with Windows. */
export const staysOn = (icon: MachineIcon | undefined, inWsl: boolean): HubState["stays"] =>
  inWsl ? "sleeps" : icon && likely[icon];
