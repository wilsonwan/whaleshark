import { unescaped } from "@whaleshark/protocol";
const pictureName = /[^/]\.(?:png|jpe?g|gif|webp|svg)$/i;

/**
 * The path of the picture file that the address of a Markdown image names on the session's
 * computer, or null for every other address, such as one on the web.
 */
export function picturePath(address: string): string | null {
  const local = address.replace(/^file:\/\/(?:localhost)?(?=\/)/i, "");
  if (/^[a-z][a-z0-9+.-]+:/i.test(local) || local.startsWith("//")) return null;
  const path = unescaped(local).replace(/^\/(?=[a-z]:)/i, "");
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..") || /\p{Cc}/u.test(path)) return null;
  const plain = (path.startsWith("/") ? "/" : "") + parts.join("/");
  return pictureName.test(plain) ? plain : null;
}
