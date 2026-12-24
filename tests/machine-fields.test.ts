import { expect, test } from "vite-plus/test";
import { checkEntry } from "../apps/desktop/src/ssh/entry";
import { checkDraft } from "../apps/web/src/machines/fields";

const hosts = [
  "[]",
  "[1:2:3:4:5:6:7]",
  "[1:2:3:4:5:6:7::]",
  "[1:2:3:4::5:6:7:8]",
  "[1::2::3]",
  "[12345::1]",
  "[::ffff:192.0.2.1]",
  "[::1.2.3]",
  "[::1.2.3.256]",
  "[::01.2.3.4]",
  "[fe80::1%]",
  "[fe80::1%eth0.1]",
  "[fe80::1%a%b]",
  "[::1",
  "::1",
  "box name",
  "a".repeat(254),
];

test.each(hosts)("the page and the main process agree on the host %j", (host) => {
  const draft = { user: "", port: "", identityFile: "", connectAtStart: true };
  const inPage = checkDraft({ ...draft, host }, 0).errors.host;
  const checked = checkEntry({ name: "box", host, connectAtStart: true }, []);
  expect(inPage).toBe(checked.ok ? undefined : checked.message);
});

test("the page and the main process agree on every printable character of a zone", () => {
  const draft = { user: "", port: "", identityFile: "", connectAtStart: true };
  const printable = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index));
  const accepted = (check: (host: string) => boolean) =>
    printable.filter((character) => check(`[fe80::1%${character}]`)).join("");
  expect(accepted((host) => !checkDraft({ ...draft, host }, 0).errors.host)).toBe(
    accepted((host) => checkEntry({ name: "box", host, connectAtStart: true }, []).ok),
  );
});
