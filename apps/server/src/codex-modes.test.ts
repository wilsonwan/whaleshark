import { plainText } from "./clean-text.ts";
import { expect, test } from "vite-plus/test";
import { accessMismatch, threadAccess, turnAccess, modeError } from "./codex-modes.ts";
import { CodexAnswerError } from "./codex-rpc.ts";

const workspace = {
  type: "workspaceWrite",
  networkAccess: false,
  writableRoots: [],
  excludeTmpdirEnvVar: true,
  excludeSlashTmp: true,
};
test.each([
  ["ask", "on-request", "user", "read-only", { type: "readOnly", networkAccess: false }],
  ["accept-edits", "on-request", "user", "workspace-write", workspace],
  ["auto", "on-request", "auto_review", "workspace-write", workspace],
  ["full-access", "never", "user", "danger-full-access", { type: "dangerFullAccess" }],
] as const)(
  "%s applies the same review rules on opening and on every turn",
  (mode, approvalPolicy, approvalsReviewer, sandbox, sandboxPolicy) => {
    const expected = { approvalPolicy, approvalsReviewer };
    const config = {
      "features.default_mode_request_user_input": true,
      ...(sandbox === "workspace-write" && {
        "sandbox_workspace_write.network_access": false,
        "sandbox_workspace_write.writable_roots": [],
        "sandbox_workspace_write.exclude_tmpdir_env_var": true,
        "sandbox_workspace_write.exclude_slash_tmp": true,
      }),
    };
    expect(threadAccess(mode)).toEqual({ ...expected, sandbox, config });
    expect(turnAccess(mode)).toEqual({ ...expected, sandboxPolicy });
    expect(accessMismatch(mode, expected, sandboxPolicy, plainText)).toBeUndefined();
    for (const settings of [
      { approvalPolicy },
      { approvalsReviewer },
      { approvalPolicy: "untrusted", approvalsReviewer },
      { approvalPolicy, approvalsReviewer: "another" },
    ])
      expect(accessMismatch(mode, settings, sandboxPolicy, plainText)).toBeDefined();
    expect(accessMismatch(mode, expected, null, plainText)).toBeDefined();
    expect(
      accessMismatch(
        mode,
        { ...expected, collaborationMode: { mode: "plan" } },
        sandboxPolicy,
        plainText,
      ),
    ).toBeDefined();
    if (mode !== "full-access")
      for (const networkAccess of [true, undefined])
        expect(
          accessMismatch(mode, expected, { ...sandboxPolicy, networkAccess }, plainText),
        ).toBeDefined();
  },
);
test.each([
  { writableRoots: ["/extra"] },
  { writableRoots: null },
  { excludeTmpdirEnvVar: false },
  { excludeSlashTmp: undefined },
])("rejects inherited workspace grants %#", (fields) => {
  expect(
    accessMismatch("auto", turnAccess("auto"), { ...workspace, ...fields }, plainText),
  ).toBeDefined();
});
test("only a refusal of the requested mode narrows it, with bounded text", () => {
  expect(
    modeError(
      new CodexAnswerError("approval_policy is not allowed " + "x".repeat(2000), -32600),
      plainText,
    ),
  ).toHaveLength(1024);
  expect(modeError(new CodexAnswerError("model unavailable", -32600), plainText)).toBeUndefined();
  expect(modeError(new Error("sandbox"), plainText)).toBeUndefined();
  expect(
    modeError(new CodexAnswerError("failed to read sandbox logs", -32600), plainText),
  ).toBeUndefined();
  expect(modeError(new CodexAnswerError("sandbox unavailable", -32603), plainText)).toBeUndefined();
});
test("escaping reported settings never takes the switch explanation over 1024 characters", () => {
  const value = "\u0000".repeat(64);
  expect(
    accessMismatch(
      "ask",
      { approvalPolicy: value, approvalsReviewer: value },
      { type: value },
      plainText,
    )!.length,
  ).toBeLessThanOrEqual(1024);
});
