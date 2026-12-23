export const commandKinds = ["test", "build", "lint", "install", "git", "search", "other"] as const;
export type CommandKind = (typeof commandKinds)[number];

const kinds: readonly [CommandKind, RegExp][] = [
  [
    "test",
    /(?:^|[\s/;&|(])(?:tests?|vitest|jest|pytest|mocha|playwright|cypress|rspec|phpunit|ctest|connectedAndroidTest|test[A-Z]\w*)(?=$|[\s:;&|)"'])/,
  ],
  [
    "lint",
    /(?:^|[\s/;&|(])(?:lint|eslint|oxlint|prettier|fmt|format|clippy|ruff|mypy|typecheck|check|biome|ktlint)(?=$|[\s:;&|)"'])/,
  ],
  [
    "build",
    /(?:^|[\s/;&|(])(?:build|make|cmake|ninja|tsc|webpack|bundle|compile|package|assemble\w*)(?=$|[\s:;&|)"'])/,
  ],
  ["install", /(?:^|[\s/;&|(])(?:install|ci|sync|apt|apt-get|dnf|brew|pip|pip3)(?=$|[\s:;&|)"'])/],
  ["git", /(?:^|[\s/;&|(])(?:git|gh)(?=$|\s)/],
  ["search", /(?:^|[\s/;&|(])(?:rg|grep|ugrep|find|fd|ls|cat|sed|head|tail)(?=$|\s)/],
];

const readLength = 2000;

/** What a shell command is for, as far as its words tell. */
export function commandKind(command: string): CommandKind {
  const text = command.slice(0, readLength);
  return kinds.find(([, pattern]) => pattern.test(text))?.[0] ?? "other";
}
