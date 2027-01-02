import { defineConfig } from "vite-plus";
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";
import {
  assignShards,
  deepGroup,
  deepTestPatterns,
  domTestPattern,
  inOrderOf,
  loadDurations,
  longestFirst,
  normalizeTestPath,
  platformExclusions,
  resolveCiMaxWorkers,
  testFilePatterns,
  testGroupVariable,
} from "./scripts/test-shards.ts";

class DurationSequencer extends BaseSequencer {
  private pathOf = (spec: TestSpecification) =>
    normalizeTestPath(spec.moduleId, this.ctx.config.root);

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const shards = assignShards(files.map(this.pathOf), loadDurations(), count);
    return inOrderOf(shards[index - 1] ?? [], files, this.pathOf);
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return inOrderOf(longestFirst(files.map(this.pathOf), loadDurations()), files, this.pathOf);
  }
}

const storedButNoSetting = [
  "apps/web/src/changes/comments.ts",
  "apps/web/src/changes/seen.ts",
  "apps/web/src/composer/draft-store.ts",
  "apps/web/src/dictation/microphones.ts",
  "apps/web/src/guests/names.ts",
  "apps/web/src/hub/choice.ts",
  "apps/web/src/hub/linked-notes.ts",
  "apps/web/src/layout/layout.ts",
  "apps/web/src/layout/project-panes.ts",
  "apps/web/src/missions/kept-cards.ts",
  "apps/web/src/missions/kept.ts",
  "apps/web/src/new-session/favorites.ts",
  "apps/web/src/new-session/kept-choices.ts",
  "apps/web/src/notifications/changes.ts",
  "apps/web/src/palette/recent.ts",
  "apps/web/src/projects/also-on.ts",
  "apps/web/src/projects/bringing.ts",
  "apps/web/src/sessions/issue-link.ts",
  "apps/web/src/shell/tool-tabs.ts",
  "apps/web/src/sidebar-filter/kept.ts",
  "apps/web/src/timeline/ReaderControls.tsx",
  "apps/web/src/timeline/seen-places.ts",
];

const maxWorkers = resolveCiMaxWorkers(process.env);
/** In milliseconds. A test that takes one second here takes five on a busy runner in the checks. */
const busyRunner = { testTimeout: 15_000, hookTimeout: 30_000 };
const waitsSetup = "scripts/test-waits-setup.ts";
const runsDeepGroup = process.env[testGroupVariable] === deepGroup;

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
          ...busyRunner,
          css: { include: [/tokens\.css/] },
          include: runsDeepGroup ? deepTestPatterns : [...testFilePatterns],
          exclude: [
            ...platformExclusions(process.platform),
            ...(runsDeepGroup ? [] : [domTestPattern, ...deepTestPatterns]),
          ],
          setupFiles: [waitsSetup, "apps/server/src/test-record-setup.ts"],
          sequence: { groupOrder: 1 },
        },
      },
      ...(runsDeepGroup
        ? []
        : [
            {
              test: {
                name: "dom",
                css: { include: [/tokens\.css/] },
                include: [domTestPattern],
                environment: "jsdom",
                ...busyRunner,
                setupFiles: [waitsSetup, "apps/web/src/test/dom-setup.ts"],
                sequence: { groupOrder: 0 },
              },
            },
          ]),
    ],
  },
});
