import { render, screen } from "@testing-library/react";
import { encode } from "uqr";
import { expect, test, vi } from "vite-plus/test";
import { sampleCode } from "./mock-source";
import { PairingQr } from "./PairingQr";
import { readPairingQr } from "./read-pairing-qr";

vi.mock("uqr", { spy: true });

const largest = `whaleshark-pair 1\nname ${"Studio 0/".repeat(200)}`.slice(0, 996) + "\n";

test.each([
  ["a code with two addresses", sampleCode().text, 15],
  ["the largest code", largest, 25],
])("%s decodes from the SVG at its displayed size", (_name, text, version) => {
  render(<PairingQr code={{ name: "studio", text }} />);
  expect(encode).toHaveBeenLastCalledWith(
    text,
    expect.objectContaining({ maxVersion: 25, ecc: "M", boostEcc: true }),
  );
  const decoded = readPairingQr(screen.getByRole("img", { name: "Code for studio" }));
  expect(decoded?.data).toBe(text);
  expect(decoded?.version).toBeLessThanOrEqual(version);
});
