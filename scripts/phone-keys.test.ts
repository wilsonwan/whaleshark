import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { phoneKeysScript } from "../apps/desktop/src/wsl/phone-ssh.ts";
import { temporaryFolder } from "../apps/desktop/src/ssh/test-support.ts";
import { pairLineText, phoneLineText } from "../apps/server/src/phones/key-lines.ts";

let home: string;
let file: string;
let remove: () => Promise<void>;

beforeEach(async () => {
  ({ path: home, remove } = await temporaryFolder());
  mkdirSync(join(home, ".ssh"), { mode: 0o700 });
  file = join(home, ".ssh/authorized_keys");
});
afterEach(() => remove());

const phone = phoneLineText("a".repeat(32), Buffer.alloc(32, 1));
const once = (expires: string) =>
  pairLineText({
    id: "b".repeat(32),
    instance: "c".repeat(12),
    publicKey: Buffer.alloc(32, 2),
    command: `sh -c 'exec /n/node /n/main.js pair ${"b".repeat(32)}'`,
    expires,
  });
const plain = `ssh-ed25519 ${phone.split(" ssh-ed25519 ")[1]!.split(" ")[0]}`;

function accepted(lines: readonly string[]): string[] {
  writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
  return read();
}
function read(): string[] {
  try {
    const text = execFileSync("sh", ["-c", phoneKeysScript, "keys", home], { encoding: "utf8" });
    return text.split("\n").filter(Boolean);
  } catch (error) {
    expect(error).toMatchObject({ status: 1, stdout: "" });
    return [];
  }
}

test.skipIf(process.platform === "win32")(
  "the SSH server for phones takes the lines the server writes and no other key",
  () => {
    const ours = [phone, once("20300101000000Z"), once("20300101000000")];
    expect(
      accepted([
        "# mine",
        plain,
        `${plain} whaleshark-phone-${"a".repeat(32)}`,
        `restrict ${plain} whaleshark-phone-${"a".repeat(32)}`,
        `command="sh" ${phone}`,
        ` ${phone}`,
        `${phone} more`,
        phone.replace(/a{32}$/, "d".repeat(32)),
        ...ours,
      ]),
    ).toEqual(ours);
  },
);

test.skipIf(process.platform === "win32")("a file that others can write lets nobody in", () => {
  expect(read()).toEqual([]);
  expect(accepted([phone])).toEqual([phone]);
  for (const path of [file, join(home, ".ssh"), home]) {
    for (const mode of [0o720, 0o702]) {
      chmodSync(path, mode);
      expect(read()).toEqual([]);
    }
    chmodSync(path, 0o700);
    expect(read()).toEqual([phone]);
  }
});
