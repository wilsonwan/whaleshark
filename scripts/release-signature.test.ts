import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { parseReleaseKey, verify } from "../apps/desktop/src/update/signature.ts";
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
  function reject(reason: string, sig: string, key = keyText) {
    expect(verify(message, sig, key)).toEqual({ ok: false, reason });
  }
  reject("Invalid signature magic.", armour({ magic: Buffer.from("SSHSIg") }));
  reject("Unsupported signature version.", armour({ version: Buffer.from([0, 0, 0, 2]) }));
  reject("Unexpected signing key.", good, testSignature(message).keyText);
  reject("Invalid signature namespace.", armour({ namespace: field("other") }));
  reject("Nonempty reserved field.", armour({ reserved: field("x") }));
  reject("Invalid signature hash.", armour({ hash: field("sha256") }));
  reject("Invalid signature type.", armour({ signature: inner("ssh-rsa", signature) }));
  for (const bytes of [signature.subarray(1), Buffer.concat([signature, Buffer.of(0)])])
    reject("Invalid signature length.", armour({ signature: inner("ssh-ed25519", bytes) }));
  reject("Unexpected trailing data.", armour({ signature: inner("ssh-ed25519", signature, "x") }));
  reject("Unexpected trailing data.", armour({}, Buffer.of(1)));
  reject("Truncated SSH field.", armour({ signature: Buffer.from([255, 255, 255, 255]) }));
  reject("Truncated SSH field.", armour({ signature: Buffer.alloc(3) }));
  reject("Invalid base64.", good.replace("U1", "!U1"));
  for (const sig of [
    good.replace("BEGIN SSH", "BEGIN OTHER"),
    good.replace("END SSH", "END OTHER"),
    good.slice(good.indexOf("\n") + 1),
    good.split("-----END")[0],
    good.replace("\n", "\n\n"),
    good + "text",
  ])
    reject("Invalid signature armour.", sig);
  for (const key of [
    keyText.replace("ed25519", "rsa"),
    keyText.replace("AAA", "A!AA"),
    keyText.repeat(2),
    keyText.replace("whaleshark-release", "test"),
  ])
    reject("Invalid release key line.", good, key);
  reject("Invalid base64.", good, keyText.replace("AAA", "AA"));
  const raw = blob.subarray(-32);
  function rejectKey(reason: string, encoded: Buffer<ArrayBuffer>) {
    const key = `ssh-ed25519 ${encoded.subarray(4).toString("base64")} whaleshark-release`;
    reject(reason, armour({ key: encoded }), key);
  }
  const rsa = inner("ssh-rsa", raw);
  reject("Unexpected signing key.", armour({ key: rsa }));
  rejectKey("Invalid public key type.", rsa);
  rejectKey("Invalid public key length.", inner("ssh-ed25519", raw.subarray(1)));
  rejectKey("Invalid public key length.", inner("ssh-ed25519", Buffer.concat([raw, Buffer.of(0)])));
  rejectKey("Unexpected trailing data.", inner("ssh-ed25519", raw, "x"));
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

test("a signature and a key of one kind never pass as the other's", () => {
  const message = Buffer.from("test\n");
  const stable = testSignature(message);
  const nightly = testSignature(message, "nightly");
  expect(verify(message, stable.armour(), stable.keyText, "stable")).toEqual({ ok: true });
  expect(verify(message, nightly.armour(), nightly.keyText, "nightly")).toEqual({ ok: true });
  expect(verify(message, nightly.armour(), nightly.keyText)).toEqual({
    ok: false,
    reason: "Invalid release key line.",
  });
  expect(verify(message, stable.armour(), stable.keyText, "nightly")).toEqual({
    ok: false,
    reason: "Invalid release key line.",
  });
  const relabelled = nightly.keyText.replace("whaleshark-nightly", "whaleshark-release");
  expect(verify(message, nightly.armour(), relabelled)).toEqual({
    ok: false,
    reason: "Invalid signature namespace.",
  });
});

test("an OpenSSH -Y sign signature under the nightly namespace verifies", () => {
  const key =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA/50/BNahkAQj9dbVEKmLcOzHLDjX8kzJdanF6G62z2 whaleshark-nightly\n";
  const signature = `-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgD/nT8E1qGQBCP11tUQqYtw7Mcs
ONfyTMl1qcXobrbPYAAAASd2hhbGVzaGFyay1uaWdodGx5AAAAAAAAAAZzaGE1MTIAAABT
AAAAC3NzaC1lZDI1NTE5AAAAQKP4j25umoArJmAbnVZAX7/tW8xzOFbPGrS2f2E+s01oC3
fViPn5Epa00vlQxGS5lCeoSrZEOUM8cTVlKBwzpgA=
-----END SSH SIGNATURE-----
`;
  const message = Buffer.from("Whaleshark interoperability test\n");
  expect(verify(message, signature, key, "nightly")).toEqual({ ok: true });
});

test("the committed nightly key is the nightly channel's only", () => {
  const text = readFileSync("apps/desktop/nightly-key.pub", "utf8");
  expect(text).toBe(
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIBDjwUlygIWh3H4Lvddaagv0i2ten2421Pz5kPn9+6nd whaleshark-nightly\n",
  );
  expect(parseReleaseKey(text, "nightly").raw).toHaveLength(32);
  expect(() => parseReleaseKey(text)).toThrow("Invalid release key line.");
});
