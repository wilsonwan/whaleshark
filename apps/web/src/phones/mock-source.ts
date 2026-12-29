import type { PairedPhone, PairingCode } from "@whaleshark/protocol";
import { ok } from "../sessions";
import type { PhonesSource } from "./source";

const day = 24 * 60 * 60_000;
const hostKey = "AAAAC3NzaC1lZDI1NTE5AAAAIAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB";

/** A code of sample data. Its secret is 32 bytes of the number 7. */
export function sampleCode(name = "studio"): PairingCode {
  const addresses = ["100.101.102.103", "192.168.1.20"].map((address) => ({
    address,
    port: 22,
    type: "ssh-ed25519",
    fingerprint: "SHA256:RXm/ruZ0eTzRXKwi1AQEDynB0VgHQ2ac9KPSFdf/YnA",
  }));
  return {
    state: "code",
    pairing: 1,
    name,
    user: "sam",
    text:
      `whaleshark-pair 1\nname ${name}\nuser sam\n` +
      addresses.map((at) => `addr ${at.address} ${at.port} ${at.type} ${hostKey}\n`).join("") +
      "once BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc\n",
    addresses,
    omitted: ["10.0.0.5"],
    expiresInMs: 5 * 60_000,
  };
}

export function samplePhones(now = Date.now()): PairedPhone[] {
  return [
    {
      id: "1".repeat(32),
      name: "Pixel 11",
      addedAt: now - 40 * day,
      lastConnectedAt: now,
      connected: true,
      key: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=",
      device: "phone",
    },
    {
      id: "2".repeat(32),
      name: "Old tablet",
      addedAt: now - 90 * day,
      lastConnectedAt: now - 3 * day,
      connected: false,
      key: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=",
      device: "phone",
    },
  ];
}

const sampleLaptop = (now = Date.now()): PairedPhone => ({
  id: "3".repeat(32),
  name: "Laptop",
  addedAt: now - 12 * day,
  lastConnectedAt: now - day,
  connected: false,
  key: "AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM=",
  device: "computer",
});

export function mockPhones(): PhonesSource {
  let status = {
    status: "available" as const,
    phones: [...samplePhones(), sampleLaptop()],
    byHand: [],
    currentId: null,
    canSignOut: true,
  };
  const listeners = new Set<() => void>();
  const step = { step: "code" as const, code: sampleCode() };
  return {
    sample: true,
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    pair: () => ({
      step: () => step,
      subscribe: () => () => {},
      answer: async () => {},
      close() {},
    }),
    async remove(id) {
      status = { ...status, phones: status.phones.filter((phone) => phone.id !== id) };
      for (const listener of listeners) listener();
      return ok({ keyElsewhere: false });
    },
    async signOutOthers() {
      const removed = status.phones.length;
      status = { ...status, phones: [] };
      for (const listener of listeners) listener();
      return ok({ removed, keyElsewhere: false, keptByHub: 0 });
    },
    close() {},
  };
}
