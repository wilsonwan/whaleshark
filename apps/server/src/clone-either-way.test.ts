import { readAddress } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { eitherWay } from "./clone-either-way.ts";
import type { CloneWays } from "./clone-ways.ts";

const signedIn: CloneWays = {
  of: (url) =>
    Promise.resolve([
      { url, options: ["-c", "sign-in"] },
      { url, options: [] },
    ]),
  refusal: () => Promise.resolve(undefined),
};

const waysOf = async (address: string) =>
  (await eitherWay(readAddress(address)!, signedIn).of("")).map(({ url, options }) =>
    [url, ...options.slice(1)].join(" "),
  );

const https = "https://github.com/acme/atlas.git";
const ssh = "git@github.com:acme/atlas.git";

test.each([
  [https, [`${https} sign-in`, https, ssh]],
  [ssh, [`${https} sign-in`, https, ssh]],
  [
    "org-12@github.com:acme/atlas.git",
    [`${https} sign-in`, https, "org-12@github.com:acme/atlas.git", ssh],
  ],
  [
    "ssh://git@ssh.github.com:443/acme/atlas.git",
    [`${https} sign-in`, https, "ssh://git@ssh.github.com:443/acme/atlas.git", ssh],
  ],
  [
    "https://git.example.com/acme/atlas",
    ["https://git.example.com/acme/atlas", "git@git.example.com:acme/atlas"],
  ],
  [
    "ada@git.example.com:acme/atlas",
    ["ada@git.example.com:acme/atlas", "https://git.example.com/acme/atlas"],
  ],
  ["ssh://git@git.example.com:2222/acme/atlas", ["ssh://git@git.example.com:2222/acme/atlas"]],
])("%s is cloned in the way that works here", async (address, ways) => {
  expect(await waysOf(address)).toEqual(ways);
});
