import { expect, test } from "vite-plus/test";
import { computerName, hostKeys, pairingCode, pairingText } from "./format";

const ed = "ssh-ed25519";
const rsa = "ssh-rsa";
const types = [ed, "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521", rsa];
const computer = { name: "studio", user: "sam", port: 22 };
const encoded = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const pin = { type: ed, encoded, address: "100.101.102.103", tailnet: true };
const lan = { ...pin, address: "192.168.1.20", tailnet: false };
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

test("the example is exactly 246 bytes with the fingerprint of the decoded public key", () => {
  expect(pairingText(computer, [pin, lan])).toBe(example);
  expect(Buffer.byteLength(example)).toBe(246);
  expect(
    pairingCode(
      computer,
      [pin, lan].map((p) => ({ ...p, output: `${p.address} ${ed} ${encoded}` })),
    ),
  ).toEqual({
    kind: "code",
    name: "studio",
    text: example,
    omitted: [],
    addresses: [pin, lan].map(({ address, tailnet }) => ({
      address,
      tailnet,
      type: ed,
      fingerprint: "SHA256:RXm/ruZ0eTzRXKwi1AQEDynB0VgHQ2ac9KPSFdf/YnA",
    })),
  });
});

test("one to four distinct IP addresses, IPv6 bracketed", () => {
  const pins = [pin, lan, { ...lan, address: "fd00::2" }, { ...lan, address: "10.1.2.3" }];
  expect(pairingText(computer, [pin])).toContain("addr 100.101.102.103 22 ");
  expect(pairingText(computer, pins)?.match(/^addr /gm)).toHaveLength(4);
  expect(pairingText(computer, pins)).toContain("addr [fd00::2] 22 ");
  for (const invalid of [
    [],
    [pin, pin],
    [...pins, { ...lan, address: "fd00::3" }],
    [{ ...pin, address: "host" }],
    [{ ...pin, address: "fd00::2%eth0" }],
  ])
    expect(pairingText(computer, invalid)).toBeUndefined();
});

test("name, user and port limits apply before serialisation", () => {
  expect(computerName("studio.example")).toBe("studio");
  expect(computerName(".local")).toBe("Linux computer");
  for (const value of ["", " ", "a".repeat(65), "é", "x\n", "a@b", "/tmp"]) {
    expect(computerName(value)).toBe("Linux computer");
    expect(pairingText({ ...computer, name: value }, [pin])).toBeUndefined();
  }
  for (const user of ["", "x".repeat(33), "X", "3abc", "a b", "a\n", "a@b", "-x", ".x"])
    expect(pairingText({ ...computer, user }, [pin])).toBeUndefined();
  for (const port of [0, 65536, 1.1, NaN])
    expect(pairingText({ ...computer, port }, [pin])).toBeUndefined();
  for (const port of [1, 65535])
    for (const user of ["_", "a0.-".repeat(8)]) {
      expect(pairingText({ name: "x".repeat(64), user, port }, [pin])).toContain(
        `user ${user}\naddr ${pin.address} ${port} `,
      );
    }
});

test("the format accepts exactly 2 KiB and refuses one byte more", () => {
  const pins = [pin, lan].map((p) => ({ ...p, type: rsa, encoded: key(rsa, 720) }));
  const name = "a".repeat(2048 - pairingText(computer, pins)!.length + computer.name.length);
  expect(pairingText({ ...computer, name }, pins)).toHaveLength(2048);
  expect(pairingText({ ...computer, name: name + "a" }, pins)).toBeUndefined();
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
      for (const type of types)
        expect(
          pairingText({ ...computer, port }, [{ ...pin, type, encoded: key(type) }]),
        ).toContain(` ${type} ${key(type)}\n`);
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
    expect(pairingText(computer, [{ ...pin, type: type!, encoded: value! }])).toBeUndefined();
  }
  for (const length of [16, 1024])
    expect(hostKeys(`${pin.address} ${ed} ${key(ed, length)}`, pin.address, 22)).toHaveLength(1);
});

test("trim from the end for two 4096-bit RSA keys, skip a key too large even alone", () => {
  const scans = [pin, lan].map((p) => ({ ...p, output: `${p.address} ${rsa} ${key(rsa, 535)}` }));
  expect(pairingCode(computer, scans)).toMatchObject({
    kind: "code",
    omitted: [lan.address],
    addresses: [{ address: pin.address }],
  });
  const huge = { ...pin, output: `${pin.address} ${ed} ${key(ed, 1024)}` };
  expect(pairingCode(computer, [huge, scans[1]!])).toMatchObject({
    omitted: [pin.address],
    addresses: [{ address: lan.address }],
  });
  expect(
    pairingCode(computer, [{ ...huge, output: huge.output + "\n" + scans[0]!.output }]),
  ).toMatchObject({ omitted: [], addresses: [{ type: rsa }] });
});

test("one address fits at 997 bytes and is omitted at 998", () => {
  const address = pin.address;
  const encoded = key(rsa, 690);
  const scans = [{ address, tailnet: true, output: `${address} ${rsa} ${encoded}` }];
  const name = "a".repeat(
    997 - pairingText(computer, [{ ...pin, type: rsa, encoded }])!.length + computer.name.length,
  );
  const limit = pairingCode({ ...computer, name }, scans);
  expect(limit.kind === "code" && limit.text.length).toBe(997);
  expect(pairingCode({ ...computer, name: name + "x" }, scans)).toEqual({
    kind: "too-large",
    omitted: [address],
  });
});

test("distinguish an oversized RSA key from a server that did not answer", () => {
  const bytes = Buffer.alloc(791, 1);
  bytes.writeUInt32BE(7);
  bytes.write("ssh-rsa", 4);
  bytes.writeUInt32BE(3, 11);
  bytes.writeUIntBE(65537, 15, 3);
  bytes.writeUInt32BE(769, 18);
  bytes[22] = 0;
  bytes[23] = 255;
  const output = `${lan.address} ssh-rsa ${bytes.toString("base64")}`;
  const silent = { ...pin, output: "" };
  expect(pairingCode(computer, [silent])).toMatchObject({ kind: "no-answer" });
  expect(pairingCode(computer, [silent, { ...lan, output }])).toEqual({
    kind: "too-large",
    omitted: [lan.address],
  });
});
