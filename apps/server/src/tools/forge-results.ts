import {
  errorCode,
  isBranchName,
  type ForgeComment,
  type ForgeIssueSummary,
  type ForgePullRequestSummary,
  type ForgePullRequest,
  type ForgeIssue,
  type ForgeRun,
  type Result,
} from "@whaleshark/protocol";
import type { ScrubOptions } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import { encodedBytes, maxResultBytes } from "./catalogue.ts";
import { fitText, pageFrom } from "./session-results.ts";

type Fields = Record<string, unknown>;
type Position = { offset?: number; cursor?: string };
type Repository = Result<"forge.issue">["repository"];
type Scrub = (text: string, options?: ScrubOptions) => string;

function unavailable(): never {
  throw new MethodError(errorCode.forgeFailed, "Unavailable forge result");
}

export class ForgeResults {
  readonly scrub: Scrub;
  constructor(scrub: Scrub) {
    this.scrub = scrub;
  }

  exact(value: string | undefined | null) {
    return value != null && this.scrub(value) === value ? value : undefined;
  }

  repository({ forge, owner, name }: Repository) {
    return this.exact(owner) && this.exact(name) && this.exact(forge)
      ? { repository: { forge, owner, name } }
      : { cut: true };
  }

  author(person: ForgeComment["author"]) {
    return person && !this.exact(person.login) ? { cut: true } : { author: person };
  }

  address(url: string | null) {
    if (url === null) return { url };
    if (!this.exact(url)) return { cut: true };
    const parsed = URL.parse(url);
    if (
      !url.startsWith("https://") ||
      !parsed ||
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      url.includes("?") ||
      url.includes("#") ||
      /[\s\\\p{Cc}]/u.test(url)
    )
      return { cut: true };
    return { url };
  }

  preview(key: string, text: string, max: number, cut = false) {
    const clean = this.scrub(text, { cut });
    const value = Array.from(clean).slice(0, max).join("");
    return { [key]: value, ...(cut || value !== clean ? { cut: true } : {}) };
  }

  page<T>(
    fields: Fields,
    rows: T[],
    { offset = 0, cursor }: Position,
    render: (row: T) => Fields,
    options: { next?: string | null; key?: string; limit?: number; from?: boolean } = {},
  ) {
    const { key = "items", limit = rows.length, from } = options;
    const end = Math.min(rows.length, offset + limit);
    const page = (items: Fields[], index: number | null) => {
      const at = index ?? end;
      const next =
        at < rows.length
          ? from
            ? { from: at + 1 }
            : { cursor, offset: at }
          : options.next
            ? { cursor: options.next, offset: 0 }
            : null;
      if (next?.cursor && !this.exact(next.cursor)) unavailable();
      return { ...fields, [key]: items, next };
    };
    const result = pageFrom(rows.slice(0, end), offset, render, page);
    if (offset >= end || (result[key] as Fields[]).length) return result;
    const row = render(rows[offset]!);
    const one = () => page([row], offset + 1);
    row.cut = true;
    for (const field of ["steps", "labels"]) {
      const values = row[field];
      if (Array.isArray(values)) {
        while (values.length && encodedBytes(one()) > maxResultBytes) values.pop();
        if (encodedBytes(one()) <= maxResultBytes) return one();
      }
    }
    const comment = row.comment;
    if (
      comment &&
      typeof comment === "object" &&
      "body" in comment &&
      typeof comment.body === "string"
    ) {
      const text = Array.from(comment.body);
      const small = fitText(text.length, (size) =>
        page(
          [{ ...row, comment: { ...comment, body: text.slice(0, size).join(""), cut: true } }],
          offset + 1,
        ),
      );
      if (encodedBytes(small) <= maxResultBytes) return small;
    }
    const oldPath = row.oldPath;
    for (const field of ["url", "oldPath", "path"]) {
      delete row[field];
      if (field === "path" && oldPath !== undefined) {
        row.oldPath = oldPath;
        if (encodedBytes(one()) <= maxResultBytes) return one();
        delete row.oldPath;
      }
      if (encodedBytes(one()) <= maxResultBytes) return one();
    }
    return unavailable();
  }

  body(fields: Fields, item: { body: string; cut: boolean }, offset = 0) {
    const { body, cut } = item;
    let points = Array.from(this.scrub(body, { cut }));
    if (points.length > 65536) points = Array.from(this.scrub(body, { cut, compact: true }));
    const end = Math.min(points.length, 65536);
    return fitText(Math.max(0, end - offset), (size) => ({
      ...fields,
      body: points.slice(offset, offset + size).join(""),
      cut: !!fields.cut || cut || offset + size < points.length,
      serverCut: cut,
      next: offset + size < end ? { offset: offset + size } : null,
    }));
  }

  comment({ id, author, createdAt, updatedAt, fromApp }: ForgeComment) {
    return {
      ...(this.exact(id) ? { id } : { cut: true }),
      ...this.author(author),
      createdAt,
      updatedAt,
      fromApp,
    };
  }

  commentPreview(item: ForgeComment) {
    return {
      cut: item.cut,
      ...this.comment(item),
      ...this.preview("body", item.body, 1000, item.cut),
    };
  }

  summary(item: ForgeIssueSummary | ForgePullRequestSummary, detail = false) {
    const { number, state, updatedAt, title } = item;
    const fields = {
      number,
      state,
      updatedAt,
      ...this.preview("title", title, detail ? 300 : 120),
      ...(detail && {
        ...this.address(item.url),
        ...this.author(item.author),
        createdAt: item.createdAt,
        comments: item.comments,
      }),
    };
    if ("head" in item) {
      const {
        head,
        base,
        headCommit,
        review,
        checks: { counts, summary },
      } = item;
      return {
        ...fields,
        review,
        checks: { summary, counts },
        ...this.identifiers({ head, base, headCommit }),
      };
    }
    return {
      ...fields,
      labels: item.labels.map((label) => this.scrub(label.name)),
      labelsMore: item.labelsMore,
    };
  }

  identifiers(values: Record<string, string | null>) {
    const fields: Fields = {};
    for (const [key, value] of Object.entries(values)) {
      const branch = key === "head" || key === "base" || key === "branch";
      if (value === null || (this.exact(value) && (!branch || isBranchName(value))))
        fields[key] = value;
      else fields.cut = true;
    }
    return fields;
  }

  issue(repository: Repository, item: ForgeIssue, position: Position) {
    const { stateReason, parent, subIssues, subIssuesMore, subIssueItems } = item;
    const related = ({ number, state, title }: NonNullable<typeof parent>) => ({
      number,
      state,
      ...this.preview("title", title, 300),
    });
    const fields = {
      ...this.repository(repository),
      ...this.summary(item, true),
      stateReason,
      parent: parent && related(parent),
      subIssues,
      subIssuesMore,
    };
    const first = subIssueItems[position.offset ?? 0];
    const fits = () =>
      encodedBytes({
        ...fields,
        subIssueItems: first ? [related(first)] : [],
        next: { offset: 50 },
      }) <= maxResultBytes;
    if ("labels" in fields) {
      if (!fits()) {
        if ("url" in fields) delete fields.url;
        fields.cut = true;
      }
      while (fields.labels.length && !fits()) {
        fields.labels.pop();
        fields.cut = true;
      }
    }
    return this.page(fields, subIssueItems, position, related, { key: "subIssueItems" });
  }

  checks(repository: Repository, pull: ForgePullRequest, position: Position, ci = false) {
    const { summary, counts, truncated, items } = pull.checks;
    const rows = items
      .filter(({ state }) => !ci || state === "failed" || state === "pending")
      .sort((a, b) => Number(b.state === "failed") - Number(a.state === "failed"));
    return this.page(
      { ...this.repository(repository), number: pull.number, summary, counts, truncated },
      rows,
      position,
      ({ name, state, url, run, job }) => ({
        ...this.preview("name", name, 200),
        state,
        ...this.address(url),
        ...(run !== undefined || job !== undefined
          ? this.exact(run) && this.exact(job)
            ? { run, job }
            : { cut: true }
          : {}),
      }),
      { limit: ci ? 20 : 100 },
    );
  }

  pull(repository: Repository, item: ForgePullRequest, part: string, position: Position) {
    const fields = { ...this.repository(repository), number: item.number };
    switch (part) {
      case "body":
        return this.body(fields, item, position.offset);
      case "checks":
        return this.checks(repository, item, position);
      case "commits":
        return this.page(
          { ...fields, commitsTotal: item.commitsTotal },
          item.commits,
          position,
          ({ author, id, headline, committedAt }) => ({
            ...this.author(author),
            ...this.identifiers({ id }),
            ...this.preview("headline", headline, 300),
            committedAt,
          }),
        );
      case "threads": {
        const rows = item.threads
          .slice()
          .sort((a, b) => Number(a.resolved) - Number(b.resolved))
          .flatMap((thread) =>
            (thread.comments.length ? thread.comments : [null]).map((comment) => ({
              thread,
              comment,
            })),
          );
        return this.page(
          { ...fields, threadsMore: item.threadsMore },
          rows,
          position,
          ({
            thread: { id, path, side, line, startLine, resolved, outdated, commentsMore },
            comment,
          }) => ({
            ...this.identifiers({ id, path }),
            side,
            line,
            startLine,
            resolved,
            outdated,
            commentsMore,
            comment: comment && this.commentPreview(comment),
          }),
        );
      }
      default: {
        const summary = {
          ...fields,
          ...this.summary(item, true),
          mergeable: item.mergeable,
          mergeMethods: item.mergeMethods,
          next: null,
        };
        if (encodedBytes(summary) > maxResultBytes && "url" in summary) {
          delete summary.url;
          summary.cut = true;
        }
        return summary;
      }
    }
  }

  diff(number: number, { shown, added, removed, diff }: Result<"forge.fileDiff">, from = 1) {
    const rows = (shown === true ? (diff.hunks ?? []) : []).flatMap(
      ({ oldStart, newStart, lines }) =>
        lines.map(({ kind, text }) => ({
          kind,
          text,
          oldLine: kind === "added" ? undefined : oldStart++,
          newLine: kind === "removed" ? undefined : newStart++,
        })),
    );
    return this.page(
      { number, shown, added, removed },
      rows,
      { offset: from - 1 },
      ({ text, ...line }) => ({ ...line, ...this.preview("text", text, 300) }),
      { key: "lines", from: true },
    );
  }

  run(repository: Repository, run: ForgeRun, position: Position) {
    const {
      jobs,
      jobsMore,
      id,
      title,
      workflow,
      event,
      actor,
      branch,
      headCommit,
      url,
      number,
      attempt,
      status,
      result,
      createdAt,
      updatedAt,
      startedAt,
      pullRequests,
      pullRequestsMore,
    } = run;
    const person = this.author(actor);
    const summary = {
      ...this.identifiers({ id, branch, headCommit }),
      ...this.preview("title", title, 300),
      ...this.preview("workflow", workflow, 200),
      ...this.preview("event", event, 50),
      ...this.address(url),
      actor: person.author,
      ...(person.cut && { cut: true }),
      number,
      attempt,
      status,
      result,
      createdAt,
      updatedAt,
      startedAt,
      pullRequests,
      pullRequestsMore,
    };
    if (encodedBytes(summary) > maxResultBytes / 2) {
      delete summary.url;
      summary.cut = true;
    }
    const failed = (task: { result: string | null }) =>
      task.result === "failed" || task.result === "timed-out" || task.result === "needs-action";
    return this.page(
      { ...this.repository(repository), run: summary, jobsMore },
      jobs.filter((job) => job.status === "running" || failed(job)),
      position,
      ({ id, name, status, result, startedAt, completedAt, steps, stepsMore, url }) => ({
        ...this.identifiers({ id }),
        ...this.preview("name", name, 200),
        status,
        result,
        startedAt,
        completedAt,
        ...this.address(url),
        steps: steps
          .filter(failed)
          .map(({ name, number, status, result, startedAt, completedAt }) => ({
            number,
            ...this.preview("name", name, 200),
            status,
            result,
            startedAt,
            completedAt,
          })),
        stepsMore,
      }),
      { key: "jobs", limit: 20 },
    );
  }

  log({ lines, total, dropped, complete, more }: Result<"forge.log">, from: number) {
    const suffix = from < 0 && !more && lines.at(-1)?.line === total;
    const text = this.scrub(lines.map((line) => line.text).join("\n"), {
      log: { before: (lines[0]?.line ?? 1) > 1 || dropped > 0, after: more },
    }).split("\n");
    if (lines.length && text.length !== lines.length) unavailable();
    const ordered = lines.map((line, index) => ({ ...line, text: text[index]! }));
    if (suffix) ordered.reverse();
    return pageFrom(
      ordered,
      0,
      ({ line, time, text, cut }) => ({ line, time, cut, ...this.preview("text", text, 300, cut) }),
      (items, index) => {
        const kept = suffix ? items.slice().reverse() : items;
        const later = more || (!suffix && index !== null);
        return {
          lines: kept,
          total,
          dropped,
          complete,
          more: later,
          first: kept[0]?.line ?? null,
          next: later ? { from: kept.at(-1)!.line + 1 } : null,
        };
      },
    );
  }
}
