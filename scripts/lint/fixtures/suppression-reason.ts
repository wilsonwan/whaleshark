const lint = ["oxlint", "eslint"].flatMap((tool) =>
  ["", "-line", "-next-line"].map((end) => tool + "-disable" + end + " example"),
);
const ts = ["@ts-expect-error", "@ts-ignore", "@ts-nocheck"];
export default {
  valid: [
    ...lint.map((s) => "// " + s + " -- upstream types disagree"),
    ...ts.map((s) => "// " + s + ": upstream types disagree"),
    "// eslint-enable",
    "// normal",
  ],
  invalid: [
    ...lint.map((s) => "// " + s + " -- two words"),
    ...ts.map((s) => "// " + s + "\n// reason comes later"),
    "/* oxlint-disable example\n -- reason comes later */",
    "// eslint-disable example because types disagree",
    "// @ts-ignore: two words",
  ],
};
