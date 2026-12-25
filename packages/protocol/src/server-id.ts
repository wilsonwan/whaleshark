import { z } from "zod";

/** A random id a server keeps for life: a lowercase UUID. Two copies of one data folder share it. */
export const serverIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, "expected a lowercase UUID");

/** The longest machine name, in characters. */
export const maxMachineNameLength = 255;
