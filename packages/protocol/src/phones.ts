import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";
import { controlCharacter } from "./projects.ts";
import { appIdSchema } from "./settings-sync.ts";

export const phoneSignOutFeature = "phone-sign-out";

/** How long a code works, from when the server made it. */
export const pairingLifetimeMs = 5 * 60_000;
export const maxPhoneNameLength = 64;
export const maxPhones = 32;
/** What a version 25 QR symbol at error correction level M holds, in bytes. */
export const maxPairingTextBytes = 997;

const port = z.int().min(1).max(65535);
const phoneId = z.string().regex(/^[0-9a-f]{32}$/);
/** An Ed25519 public key: base64 of its 32 bytes. */
export const phonePublicKeySchema = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);
const hostKey = z.object({ type: z.string().max(32), encoded: z.string().max(1368) });
const pairing = safeCount();
/** The app in which the person lets the device in. */
const by = appIdSchema.optional();
/** Six digits. Both sides derive it from the one-time key and the phone's key. */
const number = z.string().regex(/^\d{6}$/);
const oneLine = (max: number) =>
  boundedText(max).refine((text) => !controlCharacter.test(text), "expected no control character");

const phoneSchema = z.object({
  id: phoneId,
  name: oneLine(maxPhoneNameLength),
  /** Null when the server no longer has its note of the phone, only the phone's key. */
  addedAt: safeCount().nullable(),
  lastConnectedAt: safeCount().nullable(),
  connected: z.boolean(),
  /** The key on its line. The same phone has the same key on every computer. */
  key: phonePublicKeySchema.optional(),
  /** Which app last connected with the key. Missing until the server has seen one. */
  device: z.enum(["phone", "computer"]).optional(),
  /** The active hub grants this key access here, even if it was paired directly first. */
  byHub: z.boolean().optional(),
});
export type PairedPhone = z.output<typeof phoneSchema>;

const phoneByHandSchema = z.object({
  /** Names the phone in this server's lists for as long as it stays connected. */
  id: safeCount(),
  name: oneLine(maxPhoneNameLength),
  /** What the phone says its key is. It tells phones apart and decides nothing about access. */
  key: phonePublicKeySchema.optional(),
  device: z.literal("computer").optional(),
});
export type PhoneByHand = z.output<typeof phoneByHandSchema>;

const phonesSchema = z.object({
  phones: z.array(phoneSchema),
  /** The caller's managed line, null for other connections. Older servers omit it. */
  currentId: phoneId.nullable().optional(),
  /** Phones connected now without a line that Whaleshark wrote. An earlier server leaves it out. */
  byHand: z.array(phoneByHandSchema).optional(),
});
export type PhoneList = z.output<typeof phonesSchema>;

const pairingAddressSchema = z.object({
  address: z.string().max(255),
  port,
  type: z.string().max(32),
  fingerprint: z.string().max(100),
});

const madePairingSchema = z.object({
  state: z.literal("code"),
  pairing,
  /** The computer's name, and the user the phone signs in as. */
  name: oneLine(64),
  user: oneLine(32),
  /** Holds a secret. A client shows it only while it asks for a phone. */
  text: z.string().max(maxPairingTextBytes),
  addresses: z.array(pairingAddressSchema).min(1).max(4),
  /** Addresses left out to keep the code small. */
  omitted: z.array(z.string().max(255)),
  expiresInMs: safeCount(),
});
export type PairingCode = z.output<typeof madePairingSchema>;

const refusedPairingSchema = z.object({
  state: z.literal("unavailable"),
  /** The set is open. `no-ssh` comes with `command` on a system the server knows. */
  reason: z.string().max(32),
  message: boundedText(1000),
  /** A command for the person to run on the server's computer. */
  command: boundedText(500).optional(),
});
export type PairingRefusal = z.output<typeof refusedPairingSchema>;

/**
 * What happens to a pairing after its code was made. All but `asked` and `let-in` end it.
 * `connected` follows `let-in`; `already` is a phone that the computer let in before.
 */
const pairingChangeSchema = z.object({
  pairing,
  change: z.discriminatedUnion("state", [
    z.object({ state: z.literal("asked"), name: oneLine(maxPhoneNameLength), number }),
    z.object({ state: z.literal("let-in"), name: oneLine(maxPhoneNameLength) }),
    z.object({ state: z.literal("connected"), name: oneLine(maxPhoneNameLength) }),
    z.object({ state: z.literal("already") }),
    z.object({ state: z.literal("expired") }),
    z.object({ state: z.literal("left") }),
    z.object({ state: z.literal("failed"), message: boundedText(1000) }),
  ]),
});
export type PairingChange = z.output<typeof pairingChangeSchema>["change"];

const phoneAnswerSchema = z.enum(["let-in", "refused", "closed", "expired", "failed"]);
export type PhoneAnswer = z.output<typeof phoneAnswerSchema>;

/** A server answers these when it announces the `phones` feature. */
export const phoneMethods = {
  /** Gives the phones let in, and starts sending each later list as a `phones.changed` event. */
  "phones.subscribe": { params: z.object({}), result: phonesSchema },
  /**
   * Makes a code that lets one phone ask to be let in. It ends the connection's earlier one, and
   * its changes come to this connection only, as `phones.pairing` events.
   */
  "phones.pair": {
    params: z.object({
      /** The SSH server's port. The server finds it when missing. */
      port: port.optional(),
      /** Where the client reached this computer over SSH, with the host keys it was shown there. */
      reached: z
        .object({ host: z.string().min(1).max(253), port, keys: z.array(hostKey).max(8) })
        .optional(),
      /**
       * Where the client itself takes phones to the SSH server that Whaleshark set up for them.
       * The code then holds these addresses and no other, best first.
       */
      door: z
        .object({
          port,
          addresses: z
            .array(z.object({ address: z.string().min(1).max(255), tailnet: z.boolean() }))
            .min(1)
            .max(8),
        })
        .optional(),
    }),
    result: z.discriminatedUnion("state", [madePairingSchema, refusedPairingSchema]),
  },
  /** Answers the phone that asked. Only the connection that made the code can. */
  "phones.answer": { params: z.object({ pairing, letIn: z.boolean(), by }), result: z.object({}) },
  "phones.cancel": { params: z.object({ pairing }), result: z.object({}) },
  /** `keyElsewhere`: the phone's key is also on a line that Whaleshark did not write. */
  "phones.remove": {
    params: z.object({ id: phoneId }),
    result: z.object({ keyElsewhere: z.boolean() }),
  },
  /** Revokes other direct pairings and all open codes on a server with phone-sign-out. */
  "phones.signOutOthers": {
    params: z.strictObject({}),
    result: z.object({ removed: safeCount(), keyElsewhere: z.boolean(), keptByHub: safeCount() }),
  },
  /**
   * Lets a device in by its key, as a phone with a code is. The person answered it on a device that
   * is connected here. A key that is let in already stays so. `failed` has the reason for the person.
   */
  "phones.letIn": {
    params: z.object({ key: phonePublicKeySchema, name: z.string().max(1024), by }),
    result: z.discriminatedUnion("state", [
      z.object({ state: z.literal("let-in"), id: phoneId }),
      z.object({ state: z.literal("failed"), message: boundedText(1000) }),
    ]),
  },
  /** Sent by the command that a one-time key runs. `phones.answered` follows. */
  "phones.ask": {
    params: z.object({ pairing: phoneId, key: phonePublicKeySchema, name: z.string().max(1024) }),
    result: z.object({ state: z.enum(["waiting", "used"]) }),
  },
  /** Sent by a phone that scanned a code and got in with its own key, so nobody need be asked. */
  "phones.arrived": {
    params: z.object({ oneTimeKey: phonePublicKeySchema }),
    result: z.object({}),
  },
  /** A remote device can give a name for a connection by hand. A managed line keeps its name. */
  "phones.introduce": {
    params: z.object({
      name: z.string().max(1024),
      key: phonePublicKeySchema.optional(),
      device: z.enum(["phone", "computer"]).optional(),
    }),
    result: z.object({}),
  },
};

export const phoneEvents = {
  "phones.changed": { data: phonesSchema },
  "phones.pairing": { data: pairingChangeSchema },
  "phones.answered": { data: z.object({ answer: phoneAnswerSchema }) },
};
