import { z } from "zod";
import { pinnedKeysSchema, plainNameSchema } from "./computers.ts";
import { serverIdSchema } from "./directory.ts";
import { safeCount } from "./messages.ts";
import { maxPhoneNameLength, phonePublicKeySchema } from "./phones.ts";

/** How long a request for access lives. */
export const accessLifetimeMs = 5 * 60_000;
/** The most computers one request asks for. */
export const maxAccessComputers = 32;
/** The most requests that wait at one server. */
export const maxAccessRequests = 4;

/** Base64 of 32 bytes. */
const bytes32 = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/);
const request = z.string().regex(/^[0-9a-f]{32}$/);
const computerIds = z.array(serverIdSchema).min(1).max(maxAccessComputers);

/** What the asking device committed to, and shows once it has the other side's value. */
export const accessOpeningSchema = z.object({
  random: bytes32,
  /** Its Ed25519 public key. */
  key: phonePublicKeySchema,
  name: plainNameSchema(maxPhoneNameLength),
  computers: z
    .array(z.object({ id: serverIdSchema, hostKeys: pinnedKeysSchema }))
    .min(1)
    .max(maxAccessComputers),
});
export type AccessOpening = z.output<typeof accessOpeningSchema>;

const accessRequestSchema = z.object({
  request,
  commitment: bytes32,
  computers: computerIds,
  expiresInMs: safeCount(),
  /** Present once the asking device took a value and showed what it had committed to. */
  opened: z.object({ value: bytes32, opening: accessOpeningSchema }).optional(),
});
export type AccessRequest = z.output<typeof accessRequestSchema>;

const waitingSchema = z.object({ requests: z.array(accessRequestSchema) });

const outcomeSchema = {
  letIn: z.boolean(),
  /** The computers that now let the device in. */
  done: z.array(serverIdSchema).max(maxAccessComputers),
  /** Why others did not. `reason` is an open word. */
  problems: z
    .array(z.object({ id: serverIdSchema, reason: z.string().max(32) }))
    .max(maxAccessComputers),
};

/**
 * How a device without access to some computers asks for it. A server only carries these, and lets
 * nobody in. A server answers them when it announces the `other-computers` feature.
 */
export const accessMethods = {
  /**
   * Asks the devices connected to this server. It ends the connection's earlier request, and lives
   * no longer than the connection.
   */
  "access.ask": {
    params: z.object({ commitment: bytes32, computers: computerIds }),
    result: z.object({ request, expiresInMs: safeCount() }),
  },
  /** From the device that asked, once: the value it took and what it had committed to. */
  "access.open": {
    params: z.object({ request, value: bytes32, opening: accessOpeningSchema }),
    result: z.object({}),
  },
  "access.cancel": { params: z.object({ request }), result: z.object({}) },
  /** Gives the requests of other connections, and starts sending each later list. */
  "access.subscribe": { params: z.object({}), result: waitingSchema },
  /** Hands a value for the number to the device that asked. */
  "access.offer": { params: z.object({ request, value: bytes32 }), result: z.object({}) },
  /** Ends the request with the person's answer. */
  "access.answer": { params: z.object({ request, ...outcomeSchema }), result: z.object({}) },
  /**
   * Asks a computer that access is wanted to for the value of a commitment. The first value that a
   * device gives for one stands, so that every device connected to it shows the same number.
   */
  "access.agree": {
    params: z.object({ commitment: bytes32, value: bytes32 }),
    result: z.object({ value: bytes32 }),
  },
};

export const accessEvents = {
  "access.changed": { data: waitingSchema },
  "access.offered": { data: z.object({ request, value: bytes32 }) },
  /** The end of a request. `letIn` is absent when nobody answered in time. */
  "access.ended": {
    data: z.object({ request, ...outcomeSchema, letIn: z.boolean().optional() }),
  },
};
export type AccessOutcome = Omit<
  z.output<(typeof accessEvents)["access.ended"]["data"]>,
  "request"
>;

const encoder = new TextEncoder();

async function sha256(text: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** 32 fresh random bytes. */
export const accessRandom = () => base64(crypto.getRandomValues(new Uint8Array(32)));

function openingText({ random, key, name, computers }: AccessOpening): string {
  return [
    `random ${random}`,
    `key ${key}`,
    `name ${name}`,
    ...computers.flatMap(({ id, hostKeys }) => [
      `computer ${id}`,
      ...hostKeys.map(({ type, encoded }) => `host ${type} ${encoded}`),
    ]),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

export const accessCommitment = async (opening: AccessOpening): Promise<string> =>
  base64(await sha256(`whaleshark-access 1\n${openingText(opening)}`));

/** The six digits both devices show, for an opening and the other side's value. */
export async function accessNumber(opening: AccessOpening, value: string): Promise<string> {
  const digest = await sha256(
    `whaleshark-access-number 1\nvalue ${value}\n${openingText(opening)}`,
  );
  return String(new DataView(digest.buffer).getUint32(0) % 1_000_000).padStart(6, "0");
}
