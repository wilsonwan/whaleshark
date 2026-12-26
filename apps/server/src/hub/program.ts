import {
  hubDeviceListSchema,
  type HubDeviceList,
  listedComputerSchema,
  type ListedComputer,
} from "@whaleshark/protocol";

export const hubTakeStates = ["taken", "gone", "not-running", "busy", "invalid"] as const;
export type HubTakeState = (typeof hubTakeStates)[number];

/** `open` comes before the bytes of the MCP servers, and every other state ends the program. */
export const hubTakeLine = (state: HubTakeState | "open") => `WHALESHARK-HUB 1 ${state}\n`;

/** Reads the line above from what the program printed, whatever a login shell printed before it. */
export function readHubTakeLine(output: string): HubTakeState | undefined {
  const [, state] = /^WHALESHARK-HUB 1 ([a-z-]+)$/m.exec(output) ?? [];
  return hubTakeStates.find((known) => known === state);
}

export const hubDevicesLine = (list: HubDeviceList) =>
  `WHALESHARK-HUB-DEVICES 1 ${JSON.stringify(list)}\n`;

function readJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function readHubDevices(output: string): HubDeviceList | undefined {
  const [, text] = /^WHALESHARK-HUB-DEVICES 1 (\{.*\})$/m.exec(output) ?? [];
  return hubDeviceListSchema.safeParse(readJson(text)).data;
}

type Addresses = ListedComputer["addresses"];

/** Stands before the line above. A computer of an earlier version passes over it. */
export const hubAddressesLine = (addresses: Addresses) =>
  `WHALESHARK-HUB-AT 1 ${JSON.stringify(addresses)}\n`;

export function readHubAddresses(output: string): Addresses | undefined {
  const [, told] = /^WHALESHARK-HUB-AT 1 (\[.*\])$/m.exec(output) ?? [];
  return listedComputerSchema.shape.addresses.safeParse(readJson(told)).data;
}

/** The most bytes on the line that hands notices over. A full batch takes less. */
export const maxHubTakeBytes = 256 * 1024;

/** What a computer asks its key's program for to use the MCP servers. Every other word hands notices over. */
export const hubMcpWord = "hub-mcp";
/** The socket in the data folder of the hub that the program passes these requests to. */
export const hubSocketName = "hub.sock";
/** What a computer asks the program for to let devices reach it through the hub. */
export const hubReachWord = "hub-reach";
export const reachSocketName = "reach.sock";
/** What a computer asks the program for to lend its sessions to the guests of the hub. */
export const hubGuestsWord = "hub-guests";
export const guestsSocketName = "guests.sock";

/** What a computer asks the program for to be led to the SSH server of a linked computer. */
export const hubLeadWord = "hub-lead";
export const leadSocketName = "lead.sock";
/** The most computers that the hub leads one computer to at once. */
export const maxLeads = 8;
/** The socket in the data folder of a computer that takes work from linked ones. */
export const linksSocketName = "links.sock";

/** The words that lead to a socket of the server. */
export const hubSockets: ReadonlyMap<string | undefined, string> = new Map([
  [hubMcpWord, hubSocketName],
  [hubReachWord, reachSocketName],
  [hubGuestsWord, guestsSocketName],
  [hubLeadWord, leadSocketName],
]);

const memberPrefix = "WHALESHARK-MEMBER 1 ";

/** Names the line of the key to the server, before any byte of the computer. */
export const memberGreeting = (line: string) => `${memberPrefix}${line}\n`;

export function memberIn(greeting: string): string | undefined {
  const line = greeting.startsWith(memberPrefix) ? greeting.slice(memberPrefix.length) : "";
  return /^[0-9a-f]{32}$/.test(line) ? line : undefined;
}
