import { createHash } from "node:crypto";
import { expect, test } from "vite-plus/test";
import {
  computerName,
  hostKeys,
  pairingCode,
  pairingText,
  phoneNumber,
  sameKey,
  type Reachable,
} from "./code.ts";

const ed = "ssh-ed25519";
const rsa = "ssh-rsa";
const types = [ed, "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", rsa];
const computer = { name: "studio", user: "sam" };
const encoded = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const pin = { type: ed, encoded, address: "100.101.102.103", port: 22 };
const lan = { ...pin, address: "192.168.1.20" };
const seed = Buffer.alloc(32, 7);
const once = "once BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc\n";
const example = `whaleshark-pair 1
name studio
user sam
addr 100.101.102.103 22 ssh-ed25519 ${encoded}
addr 192.168.1.20 22 ssh-ed25519 ${encoded}
`;

function key(type: string, length = 60) {
  const bytes = Buffer.alloc(length, 1);
  bytes.writeUInt32BE(type.length);
  bytes.write(type, 4);
  return bytes.toString("base64");
}

const at = (address: string, ...keys: Reachable["keys"][number][]): Reachable => ({
  address,
  port: 22,
  keys,
  tailnet: address.startsWith("100."),
});

test("the one-time key is one more line after what an older phone app reads", () => {
  expect(pairingText(computer, [pin, lan], seed)).toBe(example + once);
  expect(Buffer.byteLength(example)).toBe(246);
  expect(pairingCode(computer, [at(pin.address, pin), at(lan.address, lan)], seed)).toEqual({
    text: example + once,
    omitted: [],
    addresses: [pin, lan].map(({ address }) => ({
      address,
      port: 22,
      type: ed,
      fingerprint: "SHA256:RXm/ruZ0eTzRXKwi1AQEDynB0VgHQ2ac9KPSFdf/YnA",
    })),
  });
});

test("one to four distinct addresses, IPv6 bracketed", () => {
  const pins = [pin, lan, { ...lan, address: "fd00::2" }, { ...lan, address: "box.example" }];
  expect(pairingText(computer, pins, seed)?.match(/^addr /gm)).toHaveLength(4);
  expect(pairingText(computer, pins, seed)).toContain("addr [fd00::2] 22 ");
  expect(pairingText(computer, [pin, { ...pin, port: 2222 }], seed)).toContain(" 2222 ");
  for (const invalid of [
    [],
    [pin, pin],
    [...pins, { ...lan, address: "fd00::3" }],
    [{ ...pin, address: "a b" }],
    [{ ...pin, address: "-host" }],
    [{ ...pin, address: "host\nonce x" }],
    [{ ...pin, address: "fd00::2%eth0" }],
  ])
    expect(pairingText(computer, invalid, seed)).toBeUndefined();
});

test("name, user, port and key limits apply before serialisation", () => {
  expect(computerName("studio.example")).toBe("studio");
  expect(computerName("studio", "My desk")).toBe("My desk");
  expect(computerName("studio", "é")).toBe("studio");
  expect(computerName(".local")).toBe("Linux computer");
  for (const value of ["", " ", "a".repeat(65), "é", "x\n", "a@b", "/tmp"]) {
    expect(computerName(value)).toBe("Linux computer");
    expect(pairingText({ ...computer, name: value }, [pin], seed)).toBeUndefined();
  }
  for (const user of ["", "x".repeat(33), "X", "3abc", "a b", "a\n", "a@b", "-x", ".x"])
    expect(pairingText({ ...computer, user }, [pin], seed)).toBeUndefined();
  for (const port of [0, 65536, 1.1, NaN])
    expect(pairingText(computer, [{ ...pin, port }], seed)).toBeUndefined();
  for (const length of [0, 31, 33, 64])
    expect(pairingText(computer, [pin], Buffer.alloc(length))).toBeUndefined();
  for (const port of [1, 65535])
    for (const user of ["_", "a0.-".repeat(8)]) {
      expect(pairingText({ name: "x".repeat(64), user }, [{ ...pin, port }], seed)).toContain(
        `user ${user}\naddr ${pin.address} ${port} `,
      );
    }
});

test.each(["10.2.3.4", "fd00::3"])(
  "only the exact requested host and port for %s, in preference order",
  (address) => {
    for (const port of [22, 2222]) {
      const host = port === 22 ? address : `[${address}]:${port}`;
      const wrong = port === 22 ? `[${address}]:22` : address;
      const lines = types.map((type) => `${host} ${type} ${key(type)}`).reverse();
      lines.push(
        `# ${host} ${ed} ${encoded}`,
        `${wrong} ${ed} ${encoded}`,
        `10.0.0.9 ${ed} ${encoded}`,
      );
      expect(hostKeys(lines.join("\n"), address, port)).toEqual(
        types.map((type) => ({ type, encoded: key(type) })),
      );
    }
  },
);

test("key type, length prefix, payload and base64 must all match", () => {
  const badLength = Buffer.from(encoded, "base64");
  badLength.writeUInt32BE(10);
  for (const [type, value] of [
    ["ssh-dss", key("ssh-dss")],
    [ed, key(rsa)],
    ["ecdsa-sha2-nistp256", key("ecdsa-sha2-nistp384")],
    [ed, encoded + "!"],
    [ed, badLength.toString("base64")],
    [ed, key(ed, 15)],
    [ed, key(ed, 1025)],
    [ed, "AA=="],
  ]) {
    expect(hostKeys(`${pin.address} ${type} ${value}`, pin.address, 22)).toEqual([]);
    expect(pairingText(computer, [{ ...pin, type: type!, encoded: value! }], seed)).toBeUndefined();
  }
  for (const length of [16, 1024])
    expect(hostKeys(`${pin.address} ${ed} ${key(ed, length)}`, pin.address, 22)).toHaveLength(1);
});

test("keys are the same with and without their padding", () => {
  const padded = key(rsa, 61);
  expect(padded).toMatch(/=$/);
  const short = padded.replace(/=+$/, "");
  expect(sameKey({ type: rsa, encoded: padded }, { type: rsa, encoded: short })).toBe(true);
  expect(sameKey({ type: rsa, encoded: padded }, { type: ed, encoded: short })).toBe(false);
});

test("more addresses are added only while the code stays easy to scan", () => {
  const many = ["100.64.0.1", "10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4"];
  const code = pairingCode(
    computer,
    many.map((address) => at(address, pin)),
    seed,
  )!;
  expect(code.text.length).toBeLessThanOrEqual(412);
  expect(code.addresses.map(({ address }) => address)).toEqual(many.slice(0, 3));
  expect(code.omitted).toEqual(many.slice(3));
});

test("the first address may take what a code can hold, and a key too large is left out", () => {
  const big = { type: rsa, encoded: key(rsa, 535) };
  const huge = { type: ed, encoded: key(ed, 1024) };
  expect(pairingCode(computer, [at("10.0.0.1", big), at("10.0.0.2", big)], seed)).toMatchObject({
    omitted: ["10.0.0.2"],
    addresses: [{ address: "10.0.0.1" }],
  });
  expect(pairingCode(computer, [at("10.0.0.1", huge), at("10.0.0.2", big)], seed)).toMatchObject({
    omitted: ["10.0.0.1"],
    addresses: [{ address: "10.0.0.2" }],
  });
  expect(pairingCode(computer, [at("10.0.0.1", huge, big)], seed)).toMatchObject({
    omitted: [],
    addresses: [{ type: rsa }],
  });
  expect(pairingCode(computer, [at("10.0.0.1", huge)], seed)).toBeUndefined();
});

test("one address fits at 997 bytes and not at 998", () => {
  const large = { type: rsa, encoded: key(rsa, 660) };
  const length = pairingText(computer, [{ ...pin, ...large }], seed)!.length;
  const name = "a".repeat(997 - length + computer.name.length);
  expect(pairingCode({ ...computer, name }, [at(pin.address, large)], seed)?.text.length).toBe(997);
  expect(
    pairingCode({ ...computer, name: `${name}x` }, [at(pin.address, large)], seed),
  ).toBeUndefined();
});

test("the number is six digits of both keys, so another phone or code gives another", () => {
  const phone = Buffer.alloc(32, 2);
  const digest = createHash("sha256")
    .update(Buffer.concat([Buffer.from("whaleshark-phone-number 1\n"), seed, phone]))
    .digest("hex");
  expect(phoneNumber(seed, phone)).toBe(
    String(parseInt(digest.slice(0, 8), 16) % 1_000_000).padStart(6, "0"),
  );
  expect(phoneNumber(seed, phone)).toBe("991126");
  expect(phoneNumber(seed, Buffer.alloc(32, 3))).not.toBe(phoneNumber(seed, phone));
  expect(phoneNumber(phone, phone)).not.toBe(phoneNumber(seed, phone));
});
