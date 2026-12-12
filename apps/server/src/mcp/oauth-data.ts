import { z } from "zod";
import {
  mcpEndpointSchema,
  mcpClientIdSchema,
  mcpSecretSchema,
  minSecretLength,
} from "@whaleshark/protocol";

export function parseObject(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const keys: Set<string>[] = [];
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}]/gu)) {
    const token = match[0];
    if (token === "{") keys.push(new Set());
    else if (token === "}") keys.pop();
    else {
      const decoded = JSON.parse(token) as string;
      if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(decoded)) throw new Error();
      if (/^\s*:/u.test(text.slice(match.index + token.length))) {
        const fields = keys.at(-1)!;
        if (fields.has(decoded)) throw new Error();
        fields.add(decoded);
      }
    }
  }
  return value;
}

export const bearerSchema = mcpSecretSchema.refine(
  (token) => token.length >= minSecretLength && /^[a-zA-Z0-9._~+/-]+=*$/u.test(token),
);
export const authSchema = z.enum(["none", "client_secret_basic", "client_secret_post"]);
export const issuerSchema = mcpEndpointSchema.refine((value) => !value.includes("?"));
export const bindingSchema = z.strictObject({
  issuer: issuerSchema,
  tokenEndpoint: mcpEndpointSchema,
});
export const manualSchema = z.strictObject({
  fingerprint: z.string(),
  binding: bindingSchema.optional(),
});
export const currentSchema = bindingSchema.extend({
  generation: z.uuidv4(),
  server: z.string(),
  url: z.string(),
  resource: mcpEndpointSchema,
  clientId: mcpClientIdSchema,
  auth: authSchema,
  dynamic: z.boolean(),
  refresh: z.boolean(),
  secret: z.boolean(),
  expires: z.int().positive().nullable(),
  untested: z.boolean(),
});
export type Binding = z.infer<typeof bindingSchema>;
export type Client = Binding &
  Pick<z.infer<typeof currentSchema>, "clientId" | "auth" | "dynamic" | "resource"> & {
    clientSecret?: string;
  };
export type Tokens = { access: string; refreshToken?: string; expires: number | null };
export type SignIn = Client & Tokens & { generation: string; untested: boolean };
