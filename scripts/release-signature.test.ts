import { expect, test } from "vite-plus/test";
import { verify } from "../apps/desktop/src/update/signature.ts";
import { testSignature } from "./test-release-signature.ts";

test("an OpenSSH -Y sign signature verifies", () => {
  const key =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMRDCT0cjHMcHbYlR3oonM01MWXViI+YG8aOt5qQ8dXV whaleshark-release\n";
  const signature = `-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgxEMJPRyMcxwdtiVHeiiczTUxZd
WIj5gbxo63mpDx1dUAAAASd2hhbGVzaGFyay1yZWxlYXNlAAAAAAAAAAZzaGE1MTIAAABT
AAAAC3NzaC1lZDI1NTE5AAAAQE8sWJeXnE7TAR+0ndNaQInqdIC6gKFS+O9bWMVVkvaY6Z
JgoZplknEsGQleMMAyi9UmFBJN+HkQYzpIg+tJcQA=
-----END SSH SIGNATURE-----
`;
  expect(verify(Buffer.from("Whaleshark interoperability test\n"), signature, key)).toEqual({
    ok: true,
  });
});

test("only the exact SSHSIG envelope and trusted Ed25519 key authenticate the bytes", () => {
  const message = Buffer.from("test\n");
  const { keyText, armour, field, signature, blob } = testSignature(message);
  const good = armour();
  const inner = (type: string, bytes: Buffer, extra = "") =>
    field(Buffer.concat([field(type), field(bytes), Buffer.from(extra)]));
  expect(verify(message, good, keyText)).toEqual({ ok: true });
  for (const sig of [
    armour({ magic: Buffer.from("SSHSIg") }),
    armour({ version: Buffer.from([0, 0, 0, 2]) }),
    armour({ key: field(Buffer.concat([field("ssh-rsa"), field(blob.subarray(-32))])) }),
    armour({ namespace: field("other") }),
    armour({ reserved: field("x") }),
    armour({ hash: field("sha256") }),
    armour({ signature: inner("ssh-rsa", signature) }),
    armour({ signature: inner("ssh-ed25519", signature.subarray(1)) }),
    armour({ signature: inner("ssh-ed25519", signature, "x") }),
    armour({}, Buffer.from("x")),
    armour({ signature: Buffer.from([255, 255, 255, 255]) }),
    armour({ signature: Buffer.alloc(3) }),
    good.replace("U1", "!U1"),
    good.slice(good.indexOf("\n") + 1),
    good.split("-----END")[0],
    good.replace("\n", "\n\n"),
    good + "text",
  ])
    expect(verify(message, sig, keyText).ok).toBe(false);
  for (const key of [
    testSignature(message).keyText,
    keyText.replace("ed25519", "rsa"),
    keyText.replace("AAA", "A!AA"),
    keyText.repeat(2),
    keyText.replace("whaleshark-release", "test"),
    ...[
      inner("ssh-rsa", blob.subarray(-32)),
      inner("ssh-ed25519", blob.subarray(-31)),
      inner("ssh-ed25519", blob.subarray(-32), "x"),
    ].map((b) => `ssh-ed25519 ${b.subarray(4).toString("base64")} whaleshark-release`),
  ])
    expect(verify(message, good, key).ok).toBe(false);
  expect(verify(Buffer.from("changed"), good, keyText)).toEqual({
    ok: false,
    reason: "Signature does not match.",
  });
  for (const n of [0, 1]) {
    expect(verify(message, good.padEnd(4096 + n), keyText)).toEqual({
      ok: false,
      reason: n ? "Signature too large." : "Invalid signature armour.",
    });
    expect(verify(message, good, keyText.padEnd(1024 + n))).toEqual({
      ok: false,
      reason: n ? "Release key too large." : "Invalid release key line.",
    });
  }
});
