const lint = ["oxlint", "eslint"].flatMap((tool) =>
  ["", "-line", "-next-line"].map((end) => tool + "-disable" + end + " example"),
);
const ts = ["@ts-expect-error", "@ts-ignore", "@ts-nocheck"];
export default {
  valid: [
    "/// @ts-ignore upstream types are missing",
    "/*\n * @ts-expect-error incompatible library types\n */",
    ...lint.map((s) => "// " + s + " -- upstream types disagree"),
    ...ts.map((s) => "// " + s + ": upstream types disagree"),
    "// eslint-enable",
    "// normal",
  ],
  invalid: [
    "/// @ts-ignore",
    "/*\n * @ts-ignore\n * reason too late\n */",
    "/*\n eslint-disable example\n*/",
    "/* eslint-disable */",
    "/* oxlint-disable */",
    ...lint.map((s) => "// " + s + " -- two words"),
    ...ts.map((s) => "// " + s + "\n// reason comes later"),
    "/* oxlint-disable example\n -- reason comes later */",
    "// eslint-disable example because types disagree",
    "// @ts-ignore: two words",
  ],
};
