import { createSocket } from "node:dgram";
import { isIPv4 } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";

export interface DoorAddress {
  address: string;
  /** What Windows calls the network adapter. */
  adapter: string;
  tailnet: boolean;
}

type Interfaces = Record<string, Pick<NetworkInterfaceInfo, "address" | "internal">[] | undefined>;

/** Networks that exist only inside this computer. Programs name them, in no language. */
const inside = /^vEthernet|VirtualBox|VMware|Docker|Hyper-V/i;
const local = /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/;
/** Tailscale's own range, 100.64.0.0/10. */
const tailnetRange = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const most = 8;

/** The addresses of this Windows computer that a phone may reach, `first` before the others. */
export function doorAddresses(interfaces: Interfaces, first?: string): DoorAddress[] {
  const found = Object.entries(interfaces)
    .filter(([name]) => !inside.test(name))
    .flatMap(([name, entries = []]) =>
      entries
        .filter(({ address, internal }) => !internal && isIPv4(address))
        .map(({ address }) => ({
          address,
          adapter: name,
          tailnet: /^Tailscale/i.test(name) && tailnetRange.test(address),
        })),
    )
    .filter(({ address, tailnet }) => tailnet || local.test(address));
  const rank = ({ address, tailnet }: DoorAddress) => (tailnet ? 0 : address === first ? 1 : 2);
  return found.toSorted((a, b) => rank(a) - rank(b)).slice(0, most);
}

/** The address this computer reaches others from. Connecting a UDP socket sends nothing. */
export function firstAddress(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const done = (address?: string) => {
      socket.close();
      resolve(address);
    };
    socket.once("error", () => done());
    // An address for documentation, which leads nowhere.
    socket.connect(9, "192.0.2.1", () => done(socket.address().address));
  });
}
