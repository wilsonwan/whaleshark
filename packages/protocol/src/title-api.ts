import { z } from "zod";

function validAddress(value: string) {
  if (
    !/^https?:\/\/[^/]+/i.test(value) ||
    /[\s\\?#\p{Cc}]/u.test(value) ||
    value.split("/")[2]?.includes("@")
  )
    return false;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return false;
  return (
    url.protocol === "https:" ||
    url.hostname === "localhost" ||
    url.hostname === "[::1]" ||
    /^127(?:\.\d+){3}$/.test(url.hostname)
  );
}

export const serviceAddressSchema = z
  .string()
  .max(2048)
  .refine(
    validAddress,
    "Use HTTPS (or HTTP on loopback) without credentials, a query or a fragment.",
  );
export const titleEndpointSchema = z.strictObject({
  kind: z.enum(["openai", "anthropic"]),
  address: serviceAddressSchema,
});
export const titleModelSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s\p{Cc}\p{Cs}]+$/u);
export const titleApiSchema = titleEndpointSchema.extend({ model: titleModelSchema });
export type TitleApi = z.output<typeof titleApiSchema>;
