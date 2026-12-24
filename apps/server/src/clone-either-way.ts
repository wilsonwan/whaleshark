import { otherWay, writeAddress, type RemoteAddress } from "@whaleshark/protocol";
import type { CloneWay, CloneWays } from "./clone-ways.ts";

const hostsOfGitHub: ReadonlySet<string> = new Set(["github.com", "ssh.github.com"]);

/**
 * The ways to clone a repository that another computer told of, whichever way that one took: on
 * GitHub with the sign-in of this computer and then with its SSH key, elsewhere as the address says
 * and then the other way.
 */
export function eitherWay(address: RemoteAddress, gitHub: CloneWays): CloneWays {
  const told: CloneWay = { url: writeAddress(address), options: [] };
  if (!hostsOfGitHub.has(address.host)) {
    const other = otherWay(address);
    return {
      of: () =>
        Promise.resolve([told, ...(other ? [{ url: writeAddress(other), options: [] }] : [])]),
      refusal: () => Promise.resolve(undefined),
    };
  }
  const { path } = address;
  const overHttps = writeAddress({ scheme: "https", host: "github.com", path });
  const overSsh = `git@github.com:${path}`;
  return {
    async of() {
      const ways = await gitHub.of(overHttps);
      const urls = new Set(ways.map(({ url }) => url));
      const overKey = [...(address.scheme === "ssh" ? [told.url] : []), overSsh];
      return [
        ...ways,
        ...[...new Set(overKey)].flatMap((url) => (urls.has(url) ? [] : [{ url, options: [] }])),
      ];
    },
    refusal: () => gitHub.refusal(overHttps),
  };
}
