import { expect, test } from "vite-plus/test";
import { cloneAddress } from "./clones.ts";
import cases from "./project-address-cases.json" with { type: "json" };
import {
  addressKey,
  cleanAddress,
  otherWay,
  readAddress,
  writeAddress,
} from "./project-address.ts";

const keyOf = (remote: string) => addressKey(readAddress(remote)!);

test.each(cases.same)("%s and %s are one repository", (a, b, key) => {
  expect(keyOf(a!)).toBe(key);
  expect(keyOf(b!)).toBe(key);
});

test.each(cases.different)("%s and %s are two repositories", (a, b) => {
  expect(keyOf(a!)).not.toBe(keyOf(b!));
});

test.each([
  ["https://ghp_secret@github.com/acme/tidepool.git", "https://github.com/acme/tidepool.git"],
  ["https://maren:pass@word@git.example.org/atlas", "https://git.example.org/atlas"],
  ["https://git.example.org/atlas?token=secret#secret", "https://git.example.org/atlas"],
  ["HTTPS://maren:secret@Git.Example.org:8443/a.git", "https://git.example.org:8443/a.git"],
  ["ssh://maren:secret@git.example.org:2222/atlas", "ssh://maren@git.example.org:2222/atlas"],
  ["ssh://maren:se@cret@git.example.org/atlas", "ssh://maren@git.example.org/atlas"],
  ["ssh://maren@git.example.org:22/atlas", "ssh://maren@git.example.org/atlas"],
  ["forgejo@git.example.org:maren/atlas.git", "forgejo@git.example.org:maren/atlas.git"],
  ["maren@nas:/srv/atlas.git", "ssh://maren@nas/srv/atlas.git"],
])("%s is told as %s", (remote, told) => {
  expect(cleanAddress(remote)).toBe(told);
  expect(cleanAddress(told)).toBe(told);
});

test.each([
  "",
  "ext::sh -c touch% /tmp/x",
  "ext::https://git.example.org/a",
  "fd::3",
  "file:///srv/atlas",
  "/srv/atlas",
  "./atlas",
  "../atlas",
  "~/atlas",
  "C:\\atlas",
  "C:/atlas",
  "http://git.example.org/atlas",
  "git://git.example.org/atlas",
  "ftp://git.example.org/atlas",
  "-oProxyCommand=touch /tmp/x",
  "--upload-pack=touch:x",
  "ssh://-oProxyCommand=x/atlas",
  "ssh://-oProxyCommand=x@git.example.org/atlas",
  "-oProxyCommand=x@git.example.org:atlas",
  "maren@-oProxyCommand=x:atlas",
  "https://-git.example.org/atlas",
  "https://git.example.org",
  "https://git.example.org/",
  "https://git.example.org//",
  "https:///atlas",
  "https://git.example.org:0/atlas",
  "https://git.example.org:99999/atlas",
  "https://git.example.org:80x/atlas",
  "https://git.example.org/at las",
  "https://git.example.org/atlas\n--upload-pack=x",
  "https://git.example.org/atlas\u0000",
  "https://git.example.org/atlas\u001b[2J",
  "https://git.example.org\\@evil.example/atlas",
  "maren:secret@git.example.org:atlas",
  `https://git.example.org/${"a".repeat(3000)}`,
])("%j is no address", (remote) => {
  expect(readAddress(remote)).toBeNull();
});

test("the other way there keeps the repository, and is not guessed for a port", () => {
  const other = (remote: string) => {
    const way = otherWay(readAddress(remote)!);
    return way && writeAddress(way);
  };
  expect(other("https://git.example.org/maren/atlas.git")).toBe(
    "git@git.example.org:maren/atlas.git",
  );
  expect(other("maren@git.example.org:maren/atlas.git")).toBe(
    "https://git.example.org/maren/atlas.git",
  );
  expect(other("ssh://git@git.example.org:2222/maren/atlas")).toBeNull();
  expect(other("https://git.example.org:8443/maren/atlas")).toBeNull();
  for (const [remote] of cases.same) {
    const way = other(remote!);
    if (way) {
      expect(keyOf(way)).toBe(keyOf(remote!));
      expect(cloneAddress(way)).not.toHaveProperty("error");
    }
  }
});
