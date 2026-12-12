import { render, screen } from "@testing-library/react";
import { encode } from "uqr";
import { readPairingQr } from "./read-pairing-qr";
import { expect, test, vi } from "vite-plus/test";
import type { PairingCode } from "../desktop/pairing";
import { PairingQr } from "./PairingQr";

vi.mock("uqr", { spy: true });
const ed = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";
const hosts = ["100.101.102.103", "192.168.1.20", "10.0.0.1", "fd00::1"];

function rsa(bytes: number) {
  const blob = Buffer.alloc(bytes, 1);
  blob.writeUInt32BE(7);
  blob.write("ssh-rsa", 4);
  blob.writeUInt32BE(3, 11);
  blob.writeUIntBE(65537, 15, 3);
  blob.writeUInt32BE(bytes - 22, 18);
  blob[22] = 0;
  blob[23] = 255;
  return blob.toString("base64");
}

function code(count: number, key = ed, name = "studio"): PairingCode {
  const type = key === ed ? "ssh-ed25519" : "ssh-rsa";
  const addresses = hosts
    .slice(0, count)
    .map((address, index) => ({ address, type, tailnet: index === 0, fingerprint: "" }));
  const text =
    `whaleshark-pair 1\nname ${name}\nuser sam\n` +
    addresses
      .map(
        ({ address }) =>
          `addr ${address.includes(":") ? `[${address}]` : address} 22 ${type} ${key}\n`,
      )
      .join("");
  return { kind: "code", text, name, addresses, omitted: [] };
}

const largeKey = rsa(690);
const atLimit = code(1, largeKey, "s".repeat(997 - code(1, largeKey, "s").text.length + 1));
test.each([
  ["the example", code(2)],
  ["four Ed25519 addresses", code(4)],
  ["one 4096-bit RSA address", code(1, rsa(535))],
  ["the version 25 limit", atLimit],
] as const)("%s decodes from the SVG at its displayed size", (_label, value) => {
  render(<PairingQr code={value} />);
  expect(encode).toHaveBeenLastCalledWith(
    value.text,
    expect.objectContaining({ maxVersion: 25, ecc: "M", boostEcc: true }),
  );
  const decoded = readPairingQr(
    screen.getByRole("img", {
      name: `Pairing code for ${value.name}, with ${value.addresses.length} addresses`,
    }),
  );
  expect(decoded?.data).toBe(value.text);
  expect(decoded?.version).toBeLessThanOrEqual(25);
  if (value === atLimit) {
    expect(value.text.length).toBe(997);
    expect(decoded?.version).toBe(25);
  }
});
