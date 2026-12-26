import { z } from "zod";
import { listedComputerSchema, plainNameSchema } from "./computers.ts";
import { serverIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { maxPhones, maxPhoneNameLength, phonePublicKeySchema } from "./phones.ts";
import { appIdSchema } from "./settings-sync.ts";

export const hubDevicesFeature = "hub-devices";
const key = phonePublicKeySchema;
const approval = z.object({
  key,
  name: plainNameSchema(maxPhoneNameLength),
  device: z.enum(["phone", "computer"]),
  by: appIdSchema,
});
const device = approval.extend({ at: safeCount() });
export const hubDeviceListSchema = z
  .object({
    hub: serverIdSchema,
    seq: safeCount(),
    devices: z.array(device).max(maxPhones),
    removed: z.array(z.object({ key, seq: safeCount() })),
  })
  .refine(
    ({ devices, removed, seq }) =>
      new Set([...devices, ...removed].map((d) => d.key)).size ===
        devices.length + removed.length && removed.every((r) => r.seq <= seq),
  );
export type HubDeviceList = z.output<typeof hubDeviceListSchema>;

const receipt = z.object({
  applied: safeCount(),
  elsewhere: z.array(key),
  problem: boundedText(1000).optional(),
});
export const deviceReportSchema = receipt.extend({
  on: z.boolean(),
  wait: z.boolean().optional(),
  description: listedComputerSchema.nullable(),
});
export type DeviceReport = z.output<typeof deviceReportSchema>;
const affected = z.array(
  z.object({ key, name: plainNameSchema(maxPhoneNameLength), connected: z.boolean() }),
);

export const hubDeviceMethods = {
  "hub.devices": {
    params: z.object({}),
    result: z.object({
      enabledFor: serverIdSchema.nullable(),
      affected,
      list: hubDeviceListSchema.optional(),
      computers: z.array(receipt.extend({ computer: serverIdSchema, on: z.boolean().nullable() })),
      problem: boundedText(1000).optional(),
    }),
  },
  "hub.switchDevices": {
    params: z.object({
      hub: serverIdSchema,
      on: z.boolean(),
      keep: z.array(key).max(maxPhones).optional(),
    }),
    result: z.object({ affected, done: z.boolean() }),
  },
  "hub.approveDevice": { params: approval, result: z.object({ seq: safeCount() }) },
  "hub.removeDevice": {
    params: z.object({ key }),
    result: z.object({ seq: safeCount(), keyElsewhere: z.boolean() }),
  },
  "hub.deviceComputers": {
    params: z.object({}),
    result: z.object({ computers: z.array(listedComputerSchema) }),
  },
};
