import { createHash, randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import {
  folderApprovalSchema,
  maxChoiceLabelLength,
  maxRequestIdLength,
  type FolderApproval,
  type RequestDetails,
} from "@whaleshark/protocol";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import { fitsContent } from "./item-size.ts";
import { unchanged } from "./session-approval.ts";
import { inTransaction } from "./session-store.ts";

type Approval = Extract<RequestDetails, { kind: "approval" }>;
type Scope = Pick<FolderApproval, "agent" | "project" | "path">;
export type FolderRule = {
  key: string;
  words: string;
  rule: FolderApproval["rule"];
};

export interface FolderOffer {
  identity: string;
  choice: NonNullable<Approval["folderChoice"]>;
  valid: () => boolean;
  allows: () => boolean;
  save: () => void;
}

export type OfferFolder = (
  rule: FolderRule,
  details: RequestDetails,
  eligible: () => boolean,
) => FolderOffer | undefined;

function directory(path: string) {
  try {
    if (realpathSync(path) !== path) return;
    const info = statSync(path, { bigint: true });
    if (info.isDirectory()) return [info.dev, info.ino].join("/");
  } catch {
    return;
  }
}

const sensitive =
  /password|passwd|api[_-]?key|secret|token|credential|authorization|bearer |private[_-]?key|cookie|account[_-]?id|:\/\/[^/\s]+@|\b(?:sk-|gh[pousr]_|AKIA)[a-z0-9_-]{12,}/iu;

export class FolderApprovals {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.#db = db;
    this.#now = now;
    db.exec(`CREATE TABLE IF NOT EXISTS folder_approvals (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, path TEXT NOT NULL, agent TEXT NOT NULL,
      identity TEXT NOT NULL, rule TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS active_folder_approval ON folder_approvals(identity)
      WHERE revoked_at IS NULL;`);
  }

  bind(scope: Scope, clean: TextCleaner, current: () => boolean): OfferFolder | undefined {
    const folder = directory(scope.path);
    if (!folder || /[\p{C}\p{Zl}\p{Zp}]/u.test(scope.path)) return;
    return ({ key, words, rule }, details, eligible) => {
      if (details.kind !== "approval" || !fitsText(words, maxChoiceLabelLength)) return;
      const choice = {
        id: "allow-folder",
        label: "Allow in this folder",
        words,
        reach: "always",
        allows: true,
        project: scope.project,
        path: scope.path,
      } as const;
      const visible = [
        scope.path,
        scope.project,
        choice.label,
        words,
        ...(rule.kind === "tool" ? [rule.server, rule.tool, rule.input] : [rule.command]),
        JSON.stringify(details.subject),
      ];
      const valid = () =>
        current() &&
        eligible() &&
        directory(scope.path) === folder &&
        visible.every((text) => unchanged(text, clean));
      if (
        !valid() ||
        visible.some((text) => sensitive.test(text)) ||
        !folderApprovalSchema.safeParse({ ...scope, rule, id: "check", createdAt: 0 }).success ||
        !fitsContent({
          kind: "request",
          request: "r".repeat(maxRequestIdLength),
          outcome: "open",
          details: { ...details, folderChoice: choice },
        })
      )
        return;
      const identity = createHash("sha256")
        .update(JSON.stringify([scope.project, scope.path, folder, scope.agent, rule.kind, key]))
        .digest("hex");
      return {
        identity,
        choice,
        valid,
        allows: () =>
          valid() &&
          !!this.#db
            .prepare("SELECT 1 FROM folder_approvals WHERE identity = ? AND revoked_at IS NULL")
            .get(identity),
        save: () => {
          if (!valid()) return;
          this.#db
            .prepare(`INSERT INTO folder_approvals
            (id, project, path, agent, identity, rule, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(identity) WHERE revoked_at IS NULL DO NOTHING`)
            .run(
              randomUUID(),
              scope.project,
              scope.path,
              scope.agent,
              identity,
              JSON.stringify(rule),
              this.#now(),
            );
        },
      };
    };
  }

  list(project?: string) {
    const rows = this.#db
      .prepare(`SELECT id, project, path, agent, rule, created_at AS createdAt
      FROM folder_approvals WHERE revoked_at IS NULL AND (? IS NULL OR project = ?)
      ORDER BY created_at DESC, rowid DESC`)
      .all(project ?? null, project ?? null);
    return rows.map((row) =>
      folderApprovalSchema.parse({ ...row, rule: JSON.parse(String(row.rule)) as unknown }),
    );
  }

  revoke(ids: string[]) {
    const at = this.#now();
    inTransaction(this.#db, () => {
      const revoke = this.#db.prepare(
        "UPDATE folder_approvals SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
      );
      for (const id of new Set(ids)) revoke.run(at, id);
    });
  }
}
