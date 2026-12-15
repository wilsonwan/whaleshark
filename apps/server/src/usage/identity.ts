import { createHash } from "node:crypto";
export function planAccount(label: unknown, identity?: unknown, organization?: unknown) {
  const name = typeof label === "string" ? label.trim() : "";
  const id = typeof identity === "string" && identity.trim() ? identity.trim() : name.toLowerCase();
  if (!id) return {};
  const key = createHash("sha256")
    .update(JSON.stringify([id, typeof organization === "string" ? organization : ""]))
    .digest("hex");
  return {
    account: { key, ...(name && name.length <= 254 && !/\p{Cc}/u.test(name) && { label: name }) },
  };
}
