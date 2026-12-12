import { expect, test } from "vite-plus/test";
import { checkEntry } from "../apps/desktop/src/ssh/entry";
import { checkDraft } from "../apps/web/src/machines/fields";

const addresses = [
  "::",
  "::1",
  "1::",
  "fe80::1",
  "2001:db8:0:0:0:0:0:1",
  "1:2:3:4:5:6:7",
  "1:2:3:4:5:6:7:8:9",
  "1:2:3:4:5:6:7::",
  "1:2:3:4::5:6:7:8",
  "1::2::3",
  ":::",
  ":1",
  "12345::1",
  "::ffff:192.0.2.1",
  "::1.2.3",
  "::1.2.3.256",
  "::01.2.3.4",
  "1.2.3.4",
  "g::1",
  "",
];
const printable = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index));
const zones = ["", "eth0", "eth0.1", "a%b", "a b", "é", "\u0007", ...printable];
const hosts = [
  ...addresses.map((address) => `[${address}]`),
  ...zones.map((zone) => `[fe80::1%${zone}]`),
  "[::1",
  "::1]",
  "::1",
  "box",
  "box name",
  "-box",
  "a".repeat(253),
  "a".repeat(254),
];

test.each(hosts)("the page and the main process agree on the host %j", (host) => {
  const draft = { name: "box", user: "", port: "", identityFile: "", connectAtStart: true };
  const inPage = checkDraft({ ...draft, host }, []).errors.host;
  const checked = checkEntry({ name: "box", host, connectAtStart: true }, []);
  expect(inPage).toBe(checked.ok ? undefined : checked.message);
});
