import { expect, test } from "vite-plus/test";
import { SshErrors } from "./ssh-errors.ts";

const greeted = (software: string) =>
  `debug1: Remote protocol version 2.0, remote software version ${software}\n`;
const denied = "sam@192.0.2.1: Permission denied (publickey).\n";
const check =
  "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.example/a/1\n";

function read(text: string) {
  const errors = new SshErrors();
  for (const character of text) errors.push(character);
  return errors;
}

test.each([
  [greeted("OpenSSH_10.0") + denied, "refused"],
  [greeted("Tailscale") + denied, "tailscale-refused"],
  [greeted("Tailscale") + check, "tailscale-check"],
  [greeted("OpenSSH_10.0") + check, "unreachable"],
  [`${greeted("OpenSSH_10.0")}Host key verification failed.\n`, "other-key"],
  [
    "debug1: kex_exchange_identification: banner line 0: Not allowed at this time\nConnection reset by 192.0.2.1 port 22\n",
    "blocked",
  ],
  ["ssh: connect to host 192.0.2.1 port 22: Connection timed out\n", "unreachable"],
  [`debug1: Permission denied\n${greeted("OpenSSH_10.0")}`, "unreachable"],
])("reads why ssh ended from %j", (text, failure) => {
  expect(read(text).failure).toBe(failure);
});

test("believes nothing that the hub prints after the sign-in", () => {
  const signedIn = 'Authenticated to 192.0.2.1 ([192.0.2.1]:22) using "publickey".\n';
  const errors = read(greeted("OpenSSH_10.0") + signedIn + greeted("Tailscale") + check + denied);
  expect(errors).toMatchObject({ isTailscale: false, isHeld: false, failure: "unreachable" });
});
