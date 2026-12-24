import { maxAgentTextLength, type PermissionMode } from "@whaleshark/protocol";
import { CodexAnswerError, isFields, type Fields } from "./codex-rpc.ts";
import type { TextCleaner } from "./clean-text.ts";

const workspace = {
  type: "workspaceWrite",
  networkAccess: false,
  writableRoots: [],
  excludeTmpdirEnvVar: true,
  excludeSlashTmp: true,
};

/** `reading` is not a mode of a session: Codex only reads, and nobody is asked. */
export type Access = PermissionMode | "reading";

const sandboxes = {
  reading: ["read-only", { type: "readOnly", networkAccess: false }],
  ask: ["read-only", { type: "readOnly", networkAccess: false }],
  "accept-edits": ["workspace-write", workspace],
  auto: ["workspace-write", workspace],
  "full-access": ["danger-full-access", { type: "dangerFullAccess" }],
} as const;

function review(mode: Access) {
  return {
    approvalPolicy: mode === "full-access" || mode === "reading" ? "never" : "on-request",
    approvalsReviewer: mode === "auto" ? "auto_review" : "user",
  };
}

export function threadAccess(mode: Access) {
  const [sandbox] = sandboxes[mode];
  return {
    ...review(mode),
    sandbox,
    config: {
      "features.default_mode_request_user_input": true,
      ...(sandbox === "workspace-write" && {
        "sandbox_workspace_write.network_access": false,
        "sandbox_workspace_write.writable_roots": [],
        "sandbox_workspace_write.exclude_tmpdir_env_var": true,
        "sandbox_workspace_write.exclude_slash_tmp": true,
      }),
    },
  };
}

export function turnAccess(mode: Access) {
  return { ...review(mode), sandboxPolicy: sandboxes[mode][1] };
}

export function accessMismatch(
  mode: Access,
  settings: Fields,
  sandbox: unknown,
  clean: TextCleaner,
): string | undefined {
  const expected = turnAccess(mode);
  const actual = isFields(sandbox) ? sandbox : {};
  const { approvalPolicy, approvalsReviewer } = settings;
  if (
    (!isFields(settings.collaborationMode) || settings.collaborationMode.mode !== "plan") &&
    approvalPolicy === expected.approvalPolicy &&
    approvalsReviewer === expected.approvalsReviewer &&
    actual.type === expected.sandboxPolicy.type &&
    (mode === "full-access" || actual.networkAccess === false) &&
    (actual.type !== "workspaceWrite" ||
      (Array.isArray(actual.writableRoots) &&
        actual.writableRoots.length === 0 &&
        actual.excludeSlashTmp === true &&
        actual.excludeTmpdirEnvVar === true))
  )
    return undefined;
  return clean.cut(
    `Codex did not confirm ${mode.replace("-", " ")}. It reported approval policy ${named(approvalPolicy)}, reviewer ${named(approvalsReviewer)} and sandbox ${named(actual.type)}. Whaleshark stopped it because the permissions did not match.`,
    maxAgentTextLength,
  );
}

function named(value: unknown): string {
  if (isFields(value)) value = Object.keys(value)[0];
  return typeof value === "string" && value.length <= 64 ? JSON.stringify(value) : "unknown";
}

export function isModeError(error: unknown): boolean {
  return (
    error instanceof CodexAnswerError &&
    error.code === -32600 &&
    /(?:not allowed|unavailable|unsupported|not supported|invalid|disallowed|requires?|must be|denied|restricted|forbidden|not permitted|allowed values|blocked|cannot|refus)/iu.test(
      error.message,
    ) &&
    /\b(?:approval[_ ]?policy|approvals?[_ ]?reviewer|sandbox(?:[_ ]?(?:policy|mode))?|permission[_ ]?(?:mode|profile))\b/iu.test(
      error.message,
    )
  );
}

export function modeError(error: unknown, clean: TextCleaner): string | undefined {
  return error instanceof CodexAnswerError && isModeError(error)
    ? clean.cut(error.message, maxAgentTextLength)
    : undefined;
}
