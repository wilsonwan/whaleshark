import { maxPhoneNameLength } from "@whaleshark/protocol";
import { plainText } from "../clean-text.ts";

export const unnamedPhone = "Phone";

/** What a phone calls itself, as one short line of visible text. */
export function phoneName(text: string): string {
  const line = plainText
    .line(text)
    .replace(/[\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(line).slice(0, maxPhoneNameLength).join("").trim() || unnamedPhone;
}
