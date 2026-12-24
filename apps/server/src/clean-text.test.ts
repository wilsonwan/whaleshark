import { expect, test } from "vite-plus/test";
import type { ItemContent } from "@whaleshark/protocol";
import { maxCleanedLength, TextCleaner } from "./clean-text.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { quote } from "./log.ts";

const token = "token-3f9a1c7e5b2d8460";
const lines = "first-4c1f9e\nsecond-8b2d7a";

function cleaner() {
  const secrets = new GivenSecrets();
  secrets.add(1, token);
  secrets.add(1, lines);
  return new TextCleaner(secrets);
}

const tool = (output: string): ItemContent => ({
  kind: "tool",
  tool: { kind: "command", command: "run", output, outputTruncated: false, exitCode: 0 },
  status: "done",
  duration: null,
});

test("a text is cleaned before it is cut or put on one line", () => {
  const clean = cleaner();
  expect(clean.cut(`Use ${token} now`, 12)).toBe("Use [secret…");
  expect(clean.line(`Use ${lines}\nnow`)).toBe("Use [secret] now");
  expect(clean.line(`Use\n${token} now`, 12)).toBe("Use [secret…");
  expect(clean.lines(`Use ${lines}\tor\nnow`)).toBe("Use [secret] or\nnow");
  expect(clean.quote(`Use ${lines} now`, 18)).toBe(quote("Use [secret] now", 18));
  expect(clean.quote(`Use ${lines} now`, 8)).toBe(quote("Use [secret] now", 8));
  expect(clean.whole(`Use ${lines} now`)).toBe("Use [secret] now");
});

test("a text that fits is kept as written, and one that does not is cleaned before it is cut", () => {
  const clean = cleaner();
  expect(clean.keep(`Use ${token}`)).toBe(`Use ${token}`);
  expect(clean.keep(`Use ${token} now`, 12)).toBe("Use [secret…");
  expect(clean.keepEnd(`${token} end`)).toEqual({ text: `${token} end`, cut: false });
  expect(clean.keepEnd(`${token} end`, 8)).toEqual({ text: "ret] end", cut: true });
  expect(clean.keepContent(tool(token))).toEqual(tool(token));
  const cut = clean.keepContent(tool(token + "x".repeat(1000)), 1010);
  expect(JSON.stringify(cut)).not.toContain(token.slice(-6));
});

test("a text past the length that is cleaned loses the start of a secret at its cut", () => {
  const text = "x".repeat(maxCleanedLength - 10) + token;
  const cut = cleaner().cut(text, maxCleanedLength);
  expect(cut.endsWith("x…")).toBe(true);
  expect(cut).toHaveLength(maxCleanedLength - 9);
});
