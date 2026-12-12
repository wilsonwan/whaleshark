import { render, screen } from "@testing-library/react";
import jsQR from "jsqr";
import { expect, test } from "vite-plus/test";
import type { PairingCode } from "../desktop/pairing";
import { PairingQr } from "./PairingQr";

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

function raster(svg: HTMLElement) {
  const width = Number(svg.getAttribute("width"));
  const size = Number(svg.getAttribute("viewBox")!.split(" ")[2]);
  const scale = width / size;
  expect(Number(svg.getAttribute("height"))).toBe(width);
  expect(svg.getAttribute("viewBox")).toBe(`0 0 ${size} ${size}`);
  expect(scale).toBe(Math.floor(384 / size));
  expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
  expect(svg.classList.contains("bg-(--qr-light)")).toBe(true);
  const paths = svg.querySelectorAll("path");
  expect(paths).toHaveLength(1);
  expect(paths[0]!.getAttribute("fill")).toBe("var(--qr-dark)");
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  const d = paths[0]!.getAttribute("d")!;
  const runs = [...d.matchAll(/M(\d+) (\d+)h(\d+)v1H\1z/g)];
  expect(runs.map((run) => run[0]).join("")).toBe(d);
  const bounds = [size, size, size, size];
  for (const run of runs) {
    const [x, y, length] = run.slice(1).map(Number);
    bounds[0] = Math.min(bounds[0]!, x!);
    bounds[1] = Math.min(bounds[1]!, y!);
    bounds[2] = Math.min(bounds[2]!, size - x! - length!);
    bounds[3] = Math.min(bounds[3]!, size - y! - 1);
    for (let row = y! * scale; row < (y! + 1) * scale; row++)
      for (let col = x! * scale; col < (x! + length!) * scale; col++) {
        const offset = (row * width + col) * 4;
        pixels.fill(0, offset, offset + 3);
      }
  }
  expect(bounds).toEqual([4, 4, 4, 4]);
  return jsQR(pixels, width, width, { inversionAttempts: "dontInvert" });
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
  const decoded = raster(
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
