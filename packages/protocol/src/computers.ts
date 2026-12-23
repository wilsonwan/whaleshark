import { z } from "zod";
import { maxMachineIconLength, maxMachineNameLength, serverIdSchema } from "./directory.ts";
import { boundedText } from "./messages.ts";
import { controlCharacter } from "./projects.ts";

/**
 * A server that announces it tells how other devices reach its computer, with the `computers.*`
 * methods, carries the requests of devices without access, with the `access.*` methods, and takes
 * `phones.letIn`.
 */
export const otherComputersFeature = "other-computers";

export const maxComputerAddresses = 8;
export const maxHostKeys = 8;

export const portSchema = z.int().min(1).max(65535);
/** An SSH host key as a `known_hosts` file has it: its type and the key in base64. */
export const hostKeySchema = z.object({
  type: z.string().regex(/^[a-z0-9@.-]{1,64}$/),
  encoded: z.string().regex(/^[A-Za-z0-9+/]{1,1366}={0,2}$/),
});
export type HostKey = z.output<typeof hostKeySchema>;
/** The host keys that a connection accepts, and no other. */
export const pinnedKeysSchema = z.array(hostKeySchema).min(1).max(maxHostKeys);

const invisible = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/** One short line that shows as it is: no control or invisible character, and no edge of blanks. */
export const plainNameSchema = (max: number) =>
  boundedText(max).refine(
    (text) => !controlCharacter.test(text) && !invisible.test(text) && text.trim() === text,
    "expected one line of visible text",
  );

/** A user as a computer names its own, also one of a Windows domain. */
export const listedUserSchema = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,63}$/);

/**
 * What a computer says about itself, so that a device that never saw it can connect to it. It holds
 * no secret.
 */
export const listedComputerSchema = z.object({
  /** The server's id for life. */
  id: serverIdSchema,
  name: plainNameSchema(maxMachineNameLength),
  /** An open string, absent while the server knows none. */
  icon: z.string().max(maxMachineIconLength).optional(),
  /** The user to sign in as. */
  user: listedUserSchema,
  /** Where its SSH server answers, best first. Empty while `closed` says why. */
  addresses: z
    .array(
      z.object({
        address: z.string().regex(/^[A-Za-z0-9._:][A-Za-z0-9._:-]{0,252}$/),
        port: portSchema,
      }),
    )
    .max(maxComputerAddresses),
  /** Every host key it shows at these addresses. A claim, until a device has another reason to trust it. */
  hostKeys: z.array(hostKeySchema).max(maxHostKeys),
  /** Why no other device can reach it, and what to do about it, in one line for a person. */
  closed: plainNameSchema(300).optional(),
});
export type ListedComputer = z.output<typeof listedComputerSchema>;

const prefix = "computer.";

/** The name of the saved setting that holds a computer of the list, or null once it was forgotten. */
export const computerSettingName = (id: string) => `${prefix}${id}`;

/** The id of the computer a saved setting is about, or undefined when it is another setting. */
export function computerOfSetting(name: string): string | undefined {
  if (!name.startsWith(prefix)) return undefined;
  const id = serverIdSchema.safeParse(name.slice(prefix.length));
  return id.success ? id.data : undefined;
}

/** Whether both say the same, whatever the order of their fields and what else they hold. */
export function sameComputer(a: ListedComputer, b: ListedComputer): boolean {
  const text = (computer: ListedComputer) => JSON.stringify(listedComputerSchema.parse(computer));
  return text(a) === text(b);
}

const descriptionSchema = z.object({
  /** Null while the server cannot tell. What is on the list then stays as it is. */
  computer: listedComputerSchema.nullable(),
});

/** A server answers these when it announces the `other-computers` feature. */
export const computersMethods = {
  /** Describes the server's computer, and starts sending each change as `computers.changed`. */
  "computers.subscribe": { params: z.object({}), result: descriptionSchema },
  /**
   * Tells where the client reached this computer over SSH, with the host keys it was shown there.
   * The server lists the address only when one of the keys is its own.
   */
  "computers.reached": {
    params: z.object({
      host: z.string().min(1).max(253),
      port: portSchema,
      keys: z.array(hostKeySchema).max(maxHostKeys),
    }),
    result: z.object({}),
  },
  /**
   * Tells a server in the Linux of a Windows computer where Windows takes phones to it, or with
   * null that it takes none.
   */
  "computers.door": {
    params: z.object({
      door: z
        .object({
          port: portSchema,
          addresses: z.array(z.string().min(1).max(253)).min(1).max(maxComputerAddresses),
        })
        .nullable(),
    }),
    result: z.object({}),
  },
};

export const computersEvents = {
  "computers.changed": { data: descriptionSchema },
};
