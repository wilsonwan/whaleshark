import { matchesGlob } from "node:path";
import { defineConfig } from "vite-plus";
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";
import {
  assignShards,
  discoverTestFiles,
  filesInArea,
  loadDurations,
  normalizeTestPath,
  parseTestArea,
  resolveCiMaxWorkers,
  testFilePatterns,
} from "./scripts/test-shards.ts";

const domTests = "apps/*/src/**/*.dom.test.{ts,tsx}";
const area = process.env.WHALESHARK_TEST_AREA;
const areaTests = area
  ? filesInArea(discoverTestFiles(import.meta.dirname), parseTestArea(area))
  : undefined;

class DurationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const root = this.ctx.config.root;
    const byPath = new Map<string, TestSpecification[]>();
    for (const spec of files) {
      const rel = normalizeTestPath(spec.moduleId, root);
      const list = byPath.get(rel);
      if (list) list.push(spec);
      else byPath.set(rel, [spec]);
    }
    const assigned = assignShards([...byPath.keys()], loadDurations(), count)[index - 1] ?? [];
    return assigned.flatMap((rel) => byPath.get(rel) ?? []);
  }
}

const storedButNoSetting = [
  "apps/web/src/changes/comments.ts",
  "apps/web/src/changes/seen.ts",
  "apps/web/src/composer/draft-store.ts",
  "apps/web/src/hub/choice.ts",
  "apps/web/src/layout/layout.ts",
  "apps/web/src/new-session/favorites.ts",
  "apps/web/src/new-session/kept-choices.ts",
  "apps/web/src/notifications/changes.ts",
  "apps/web/src/palette/recent.ts",
  "apps/web/src/projects/also-on.ts",
  "apps/web/src/projects/bringing.ts",
  "apps/web/src/sessions/issue-link.ts",
  "apps/web/src/shell/tool-tabs.ts",
  "apps/web/src/timeline/ReaderControls.tsx",
];

const maxWorkers = resolveCiMaxWorkers(process.env);

export default defineConfig({
  fmt: { ignorePatterns: ["apps/android/**"] },
  lint: {
    jsPlugins: ["./scripts/lint/index.ts"],
    plugins: ["typescript", "import", "react", "unicorn", "oxc"],
    rules: {
      "workspace/app-boundary": "error",
      "workspace/suppression-reason": "error",
      "import/no-cycle": "error",
      "typescript/use-unknown-in-catch-callback-variable": "error",
      "no-empty": "error",
      "typescript/switch-exhaustiveness-check": [
        "error",
        { considerDefaultExhaustiveForUnions: true, allowDefaultCaseForExhaustiveSwitch: true },
      ],
      "typescript/no-misused-promises": "error",
      "typescript/no-floating-promises": "error",
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "no-unsafe-finally": "error",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-useless-call": "error",
      "no-else-return": "error",
      "prefer-exponentiation-operator": "error",
      "prefer-object-has-own": "error",
      "typescript/consistent-generic-constructors": "error",
      "typescript/consistent-indexed-object-style": "error",
      "typescript/consistent-type-assertions": "error",
      "typescript/no-confusing-non-null-assertion": "error",
      "typescript/no-unsafe-function-type": "error",
      "typescript/prefer-function-type": "error",
      "typescript/prefer-ts-expect-error": "error",
      "unicorn/consistent-empty-array-spread": "error",
      "unicorn/empty-brace-spaces": "error",
      "unicorn/no-instanceof-builtins": "error",
      "unicorn/no-unnecessary-array-splice-count": "error",
      "unicorn/no-zero-fractions": "error",
      "unicorn/prefer-array-flat-map": "error",
      "unicorn/prefer-date-now": "error",
      "unicorn/prefer-import-meta-properties": "error",
      "unicorn/prefer-math-min-max": "error",
      "unicorn/prefer-node-protocol": "error",
      "unicorn/prefer-object-from-entries": "error",
      "unicorn/prefer-regexp-test": "error",
      "react/no-object-type-as-default-prop": "error",
      "react/jsx-fragments": "error",
      "react/jsx-key": "error",
      "react/jsx-no-duplicate-props": "error",
      "react/jsx-no-target-blank": "error",
      "react/jsx-no-undef": "error",
      "react/jsx-pascal-case": "error",
      "react/no-children-prop": "error",
      "react/self-closing-comp": "error",
      "react/refs": "off",
      "react/set-state-in-effect": "off",
      "react/immutability": "off",
      "react/purity": "off",
      "react-hooks/exhaustive-deps": "error",
    },
    overrides: [
      { files: ["{scripts,tests}/**"], rules: { "workspace/dropped-error": "error" } },
      {
        files: ["{scripts,tests}/**/*.test.{ts,tsx}"],
        rules: { "workspace/real-sleep": "error", "workspace/polling": "error" },
      },
      { files: ["packages/**"], rules: { "workspace/dropped-error": "error" } },
      {
        files: ["packages/**/*.test.{ts,tsx}"],
        rules: {
          "workspace/real-sleep": "error",
          "workspace/polling": "error",
          "workspace/runner-defaults": "error",
        },
      },
      {
        files: ["apps/{web,desktop}/**/*.test.{ts,tsx}"],
        rules: { "workspace/real-sleep": "error", "workspace/polling": "error" },
      },
      { files: ["apps/web/**/*.test.{ts,tsx}"], rules: { "workspace/runner-defaults": "error" } },
      {
        files: ["apps/desktop/**/*.test.{ts,tsx}"],
        rules: { "workspace/clock-assertion": "error" },
      },
      {
        files: ["**/*"],
        excludeFiles: ["**/*.test.ts", "**/*.test.tsx", "**/test/**", "**/*stand-in*"],
        rules: {
          "typescript/no-unsafe-assignment": "error",
          "typescript/no-unsafe-member-access": "error",
          "typescript/no-unsafe-call": "error",
          "typescript/no-unsafe-return": "error",
          "typescript/no-unsafe-argument": "error",
        },
      },
      { files: ["apps/web/**"], rules: { "react-hooks/rules-of-hooks": "error" } },
      {
        files: ["apps/web/src/**"],
        excludeFiles: [
          "**/*.test.{ts,tsx}",
          "apps/web/src/test/**",
          "apps/web/src/saved-settings/**",
          ...storedButNoSetting,
        ],
        rules: { "workspace/saved-settings": "error" },
      },
      {
        files: [
          "apps/server/src/{acp,antigravity,claude-code,codex,copilot,grok,opencode,pi}{,-*}.ts",
        ],
        excludeFiles: ["**/*.test.ts", "**/*stand-in*", "**/*test-support*"],
        rules: { "workspace/clean-before-cut": "error" },
      },
    ],
    ignorePatterns: ["apps/android/**", "scripts/lint/fixtures/**"],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    ...(maxWorkers !== undefined ? { maxWorkers } : {}),
    sequence: { sequencer: DurationSequencer },
    projects: [
      {
        test: {
          name: "node",
          include: areaTests ?? [...testFilePatterns],
          exclude: [domTests],
          setupFiles: ["apps/server/src/test-record-setup.ts"],
        },
      },
      {
        test: {
          name: "dom",
          include: areaTests?.filter((file) => matchesGlob(file, domTests)) ?? [domTests],
          environment: "jsdom",
          setupFiles: ["apps/web/src/test/dom-setup.ts"],
        },
      },
    ],
  },
});
