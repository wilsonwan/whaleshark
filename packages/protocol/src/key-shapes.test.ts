import { expect, test } from "vite-plus/test";
import {
  envNameSchema,
  hiddenKeyExamples,
  hideKeys,
  keyShapeExamples,
  keyShapes,
  maskKey,
  matchKey,
} from "./index.ts";

test("each example gets the name and mask it lists, or none", () => {
  for (const example of keyShapeExamples) {
    const match = matchKey(example.text);
    expect({ text: example.text, name: match?.shape.name ?? null }).toEqual({
      text: example.text,
      name: example.name,
    });
    expect(match && maskKey(match)).toBe(example.masked);
  }
});

test("every shape has an example and suggests a valid variable name", () => {
  for (const shape of keyShapes) {
    expect(envNameSchema.safeParse(shape.name).success).toBe(true);
    expect(keyShapeExamples.some((example) => example.text.trim().startsWith(shape.prefix))).toBe(
      true,
    );
  }
});

test("a shape whose prefix starts another's is checked first", () => {
  keyShapes.forEach((shape, index) => {
    for (const later of keyShapes.slice(index + 1))
      expect(later.prefix.startsWith(shape.prefix) && later.prefix !== shape.prefix).toBe(false);
  });
  expect(matchKey("sk-or-" + "x".repeat(30))?.shape.name).toBe("OPENROUTER_API_KEY");
  expect(matchKey("sk-ant-" + "x".repeat(30))?.shape.name).toBe("ANTHROPIC_API_KEY");
});

test("the mask shows the prefix and the last four characters only", () => {
  const key = "sk-" + "0".repeat(40) + "WXYZ";
  const match = matchKey(key)!;
  expect(match.key).toBe(key);
  expect(maskKey(match)).toBe("sk-••••••••WXYZ");
  expect(maskKey(match)).not.toContain("0");
});

test("each key inside a text is masked and the rest stays", () => {
  for (const { text, hidden } of hiddenKeyExamples) expect(hideKeys(text)).toBe(hidden);
});
