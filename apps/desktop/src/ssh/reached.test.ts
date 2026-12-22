import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { reachedMachine } from "./reached";
import { setStandIn, writeStandInSsh } from "./stand-in";
import { temporaryFolder } from "./test-support";

const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const config = "user sam\nhostname studio.example\nport 2222\n";
let bin: string;
let remove: () => Promise<void>;

beforeEach(async () => {
  let root: string;
  ({ path: root, remove } = await temporaryFolder());
  bin = writeStandInSsh(join(root, "bin"));
});

afterEach(() => remove());

function keyscan(output: string) {
  const program = join(bin, "ssh-keyscan");
  writeFileSync(
    program,
    `#!/bin/sh\n[ "$4 $7" = "2222 studio.example" ] || exit 1\n/bin/cat <<'E'\n${output}E\n`,
  );
  chmodSync(program, 0o755);
}

const read = () => reachedMachine({ host: "studio" }, { env: { PATH: bin } });

test("gives the real host and port with the keys seen there", async () => {
  setStandIn(bin, { config });
  keyscan(
    `# studio.example:2222 SSH-2.0-OpenSSH_10.0\n[studio.example]:2222 ssh-ed25519 ${key}\nbad line\n`,
  );
  expect(await read()).toEqual({
    host: "studio.example",
    port: 2222,
    keys: [{ type: "ssh-ed25519", encoded: key }],
  });
});

test.each(["proxyjump gate\n", "proxycommand nc %h %p\n"])(
  "gives nothing when another computer is in between: %s",
  async (proxy) => {
    setStandIn(bin, { config: config + proxy });
    keyscan(`[studio.example]:2222 ssh-ed25519 ${key}\n`);
    expect(await read()).toBeUndefined();
  },
);

test("gives nothing when no key was seen or ssh-keyscan is missing", async () => {
  setStandIn(bin, { config });
  expect(await read()).toBeUndefined();
  keyscan("");
  expect(await read()).toBeUndefined();
});
