import { createHash } from "node:crypto";
import type { ParsedParams, Result } from "@whaleshark/protocol";
import { privateDataPath } from "./files-call.ts";
import type { Forges } from "./forge.ts";
import { quote } from "./log.ts";
import { compareChanges } from "./pull-request-comparison.ts";
import { proposalInput } from "./pull-request-input.ts";
import { readRuledCommit, textLine } from "./pull-request-text.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

type Written = Result<"git.writeMessage">;
type Text = Pick<Written, "message" | "body">;

const maxKept = 100;

interface Options {
  dataDir: string;
  sessions: Pick<Sessions, "commitWriter">;
  forges: Pick<Forges, "request" | "locate" | "branch">;
  clock: SessionClock;
  log: (line: string) => void;
}

/** Keeps the last text of each session, so that asking again about the same changes with the same rules asks no model. */
export class CommitTexts {
  #options: Options;
  #kept = new Map<string, { changes: string; text: Promise<Text> }>();

  constructor(options: Options) {
    this.#options = options;
  }

  async write({ session, staged, paths }: ParsedParams<"git.writeMessage">): Promise<Written> {
    const { sessions, forges, clock, log, dataDir } = this.#options;
    const startedAt = clock.now();
    const writer = sessions.commitWriter(session);
    const plain = { message: textLine(writer.title, writer.scrub), generated: false };
    if (!writer.offered()) return plain;
    const request = forges.request();
    const location = await forges.locate({ session }, request);
    const branch = (await forges.branch(location)) ?? "HEAD";
    const dataPath = privateDataPath(location.repository.root, dataDir, writer.worktree);
    const comparison = await compareChanges(location, { staged, paths, dataPath });
    if (!comparison.total && !comparison.more) return { message: "", generated: false };
    const input = await proposalInput(writer.request, branch, branch, comparison, writer.scrub);
    const { style } = writer.rules;
    const changes = createHash("sha256")
      .update(JSON.stringify([writer.rules, input.text]))
      .digest("hex");
    let kept = this.#kept.get(session);
    if (kept?.changes !== changes) {
      const text = writer
        .write(input.text, startedAt)
        .then((answer = ""): Text =>
          style === "custom"
            ? readRuledCommit(answer, writer.scrub)
            : { message: textLine(answer, writer.scrub) },
        );
      kept = { changes, text };
      this.#keep(session, kept);
    }
    const text = await kept.text;
    const { message } = text;
    if (!message && this.#kept.get(session) === kept) this.#kept.delete(session);
    log(
      `git.writeMessage on session ${quote(session, 200)} ended with ${message ? "generated" : "plain"} after ${clock.now() - startedAt} ms`,
    );
    return message ? { ...text, generated: true } : plain;
  }

  #keep(session: string, kept: { changes: string; text: Promise<Text> }) {
    this.#kept.delete(session);
    this.#kept.set(session, kept);
    const [oldest] = this.#kept.keys();
    if (this.#kept.size > maxKept && oldest !== undefined) this.#kept.delete(oldest);
  }
}
