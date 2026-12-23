import type { HostKey } from "@whaleshark/protocol";
import { sameKey, validKey, type Reachable } from "./code.ts";
import { bareHost } from "./ssh.ts";

/** Where a client reached this computer over SSH, with the host keys it was shown there. */
export interface ReachedAt {
  host: string;
  port: number;
  keys: readonly HostKey[];
}

/**
 * The address the app came in by, when it is not one of the computer's own and a host key seen
 * there is one of the computer's.
 */
export function outsideAddress(
  { host, port, keys }: ReachedAt,
  local: readonly Reachable[],
  own: Reachable["keys"],
): Reachable[] {
  const address = bareHost(host);
  if (/^(localhost|127\..*|::1)$/i.test(address) || /\.ts\.net\.?$/i.test(address)) return [];
  if (local.some((item) => item.address === address && item.port === port)) return [];
  const verified = own.filter((key) => keys.some((seen) => validKey(seen) && sameKey(seen, key)));
  return verified.length ? [{ address, port, keys: verified, tailnet: false }] : [];
}
