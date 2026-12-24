import { z } from "zod";
import { cloudKeySchema } from "./dictation.ts";
import { serviceAddressSchema } from "./title-api.ts";

export const recordReceiverFeature = "record-receiver";

const receiverParamsSchema = z.strictObject({
  /** The server adds `/v1/traces` and `/v1/logs`. */
  address: serviceAddressSchema,
  /** Left out: the saved key, when the address is the saved one. Null: none. */
  key: cloudKeySchema.nullable().optional(),
});

export const recordReceiverMethods = {
  /** Where the server sends its record. */
  "record.receiver": {
    params: z.strictObject({}),
    result: z.object({
      /** Null while nothing is sent. */
      address: z.string().nullable(),
      keySet: z.boolean(),
      /** Why the last try failed, in words for the person. Left out when it did not. */
      problem: z.string().optional(),
    }),
  },
  /** Sends what is recorded from now on. A key of another address is deleted. */
  "record.setReceiver": { params: receiverParamsSchema, result: z.object({}) },
  /** Stops the sending and deletes the address and the key. */
  "record.removeReceiver": { params: z.strictObject({}), result: z.object({}) },
  /** Sends two empty messages. It fails with `failed` when the receiver does not take both. */
  "record.testReceiver": { params: receiverParamsSchema, result: z.object({}) },
};
