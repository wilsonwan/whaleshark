interface Address {
  address: string;
  type: string;
  tailnet: boolean;
  fingerprint: string;
}

export interface PairingCode {
  kind: "code";
  name: string;
  text: string;
  addresses: Address[];
  omitted: string[];
}

export type PairingReply =
  | PairingCode
  | { kind: "no-answer"; omitted: string[] }
  | { kind: "invalid-user" | "missing" | "no-address" | "failed" };

export interface DesktopPairing {
  read(port: number): Promise<PairingReply>;
  cancel(): void;
}

const address = (value: unknown) =>
  typeof value === "string" && /^[a-fA-F0-9:.]{2,45}$/.test(value);

function validReply(value: unknown): value is PairingReply {
  if (!value || typeof value !== "object") return false;
  const reply = value as PairingReply;
  if (reply.kind === "invalid-user" || reply.kind === "no-address" || reply.kind === "missing")
    return true;
  if (reply.kind !== "code" && reply.kind !== "no-answer") return false;
  if (!Array.isArray(reply.omitted) || reply.omitted.length > 8 || !reply.omitted.every(address))
    return false;
  return (
    reply.kind === "no-answer" ||
    (typeof reply.name === "string" &&
      /^[ -~]{1,64}$/.test(reply.name) &&
      typeof reply.text === "string" &&
      reply.text.length <= 997 &&
      /^whaleshark-pair 1\n[ -~\n]+\n$/.test(reply.text) &&
      Array.isArray(reply.addresses) &&
      reply.addresses.length >= 1 &&
      reply.addresses.length <= 4 &&
      reply.addresses.every(
        (a) =>
          address(a?.address) &&
          typeof a.tailnet === "boolean" &&
          typeof a.type === "string" &&
          /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521))$/.test(a.type) &&
          typeof a.fingerprint === "string" &&
          /^SHA256:[A-Za-z0-9+/]{43}$/.test(a.fingerprint),
      ))
  );
}

export function readPairing(value: unknown): DesktopPairing | undefined {
  const source = value as DesktopPairing | undefined;
  if (typeof source?.read !== "function" || typeof source.cancel !== "function") return;
  return {
    async read(port) {
      try {
        const result: unknown = await source.read(port);
        if (validReply(result)) return result;
      } catch {
        return { kind: "failed" };
      }
      return { kind: "failed" };
    },
    cancel: () => source.cancel(),
  };
}
