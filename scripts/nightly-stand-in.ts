import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import type { CheckRun, JobResult } from "./nightly-checks.ts";
import type { Runner } from "./release-command.ts";

interface Asset {
  id: number;
  name: string;
  size: number;
  state: string;
  text: string;
}

interface Release {
  id: number;
  tag: string;
  draft: boolean;
  prerelease: boolean;
  latest: string;
  commit: string;
  notes: string;
  publishedAt: string;
  assets: Asset[];
}

interface Merge {
  oid: string;
  title: string;
}

type Outcome = "refused" | "cut off" | undefined;

const keptText = 4096;
const address = "https://github.com/wilsonwan/whaleshark/pull/";

/**
 * A stand-in for `gh` and `git` that keeps the repository's releases and tags in memory. As on
 * GitHub, a draft has no tag, and only a nightly tag can be deleted. `merges` is the history of
 * `main`, the newest first.
 */
export class GitHubStandIn {
  releases: Release[] = [];
  tags = new Map<string, string>();
  calls: string[][] = [];
  /** The runs of `check` on `main`, the newest first, as GitHub lists them. */
  runs: (CheckRun & { jobs: JobResult[] })[] = [];
  /** The commits whose workflow files differ from those on the default branch. */
  otherWorkflows = new Set<string>();
  /** Makes a call fail before it changes anything (`refused`) or after it did (`cut off`). */
  outcome: (args: readonly string[]) => Outcome = () => undefined;
  readonly merges: Merge[];
  private now: () => Date;
  private lastId = 0;

  constructor(merges: Merge[], now: () => Date) {
    this.merges = merges;
    this.now = now;
  }

  get pointer() {
    const feed = this.releases.find(({ tag }) => tag === "nightly-feed");
    return feed?.assets.find(({ name }) => name === "nightly.json")?.text;
  }

  publish(tag: string, commit: string, publishedAt = this.now()) {
    this.tags.set(tag, commit);
    this.releases.push({
      id: ++this.lastId,
      tag,
      draft: false,
      prerelease: tag !== "v0.0.1",
      latest: "false",
      commit,
      notes: "",
      publishedAt: publishedAt.toISOString(),
      assets: [],
    });
  }

  point(version: string, name = "nightly.json") {
    if (!this.tags.has("nightly-feed")) this.publish("nightly-feed", this.merges[0].oid);
    this.release("nightly-feed").assets.push(
      this.asset(name, Buffer.from(JSON.stringify({ version }))),
    );
  }

  run: Runner = (command, args) => {
    this.calls.push([command, ...args]);
    const outcome = this.outcome(args);
    if (outcome === "refused") return this.result("", 1, outcome);
    try {
      const text = command === "git" ? this.git(args) : this.gh(args);
      return this.result(text, outcome ? 1 : 0);
    } catch (error) {
      return this.result("", 1, String(error));
    }
  };

  private result(text: string, status: number, error = "") {
    return { status, stdout: Buffer.from(text), stderr: Buffer.from(error) };
  }

  private asset(name: string, bytes: Buffer): Asset {
    return {
      id: ++this.lastId,
      name,
      size: bytes.length,
      state: "uploaded",
      text: bytes.toString(),
    };
  }

  private attach(release: Release, path: string) {
    const name = basename(path);
    if (release.assets.some((asset) => asset.name === name)) throw new Error("already_exists");
    const { size } = statSync(path);
    const asset = this.asset(name, size <= keptText ? readFileSync(path) : Buffer.alloc(0));
    release.assets.push({ ...asset, size });
  }

  private release(tag: string) {
    const release = this.releases.find((candidate) => candidate.tag === tag);
    if (!release) throw new Error("release not found");
    return release;
  }

  private removeTag(tag: string) {
    if (!/^v.*-nightly\./.test(tag) || !this.tags.delete(tag)) throw new Error("tag not removed");
  }

  private git(args: string[]) {
    if (args[0] === "rev-list") {
      const [from, to] = args[1].split("..");
      const oids = this.merges.map(({ oid }) => oid);
      const limit = Number(/^--max-count=(\d+)$/.exec(args[2] ?? "")?.[1] ?? Infinity);
      const listed = to
        ? oids.slice(oids.indexOf(to), oids.indexOf(this.tags.get(from.replace("refs/tags/", ""))!))
        : oids.slice(oids.indexOf(from));
      return listed.slice(0, limit).join("\n");
    }
    const tag = /^refs\/tags\/(.+)\^\{commit\}$/.exec(args[1])?.[1];
    const oid = tag ? this.tags.get(tag) : this.merges[0].oid;
    if (args[0] !== "rev-parse" || !oid) throw new Error("Unexpected git command");
    return oid + "\n";
  }

  private gh([area, action, ...rest]: string[]) {
    if (area === "api") return this.api([action, ...rest]);
    if (area === "pr" && action === "list")
      return JSON.stringify(
        this.merges.map(({ oid, title }, index) => ({
          title,
          url: address + (this.merges.length - index),
          mergeCommit: { oid },
        })),
      );
    if (area !== "release") throw new Error("Unexpected gh command");
    return this.releaseCommand(action, rest);
  }

  private refuseOtherWorkflows(commit: string) {
    if (this.otherWorkflows.has(commit)) throw new Error("HTTP 404: Not Found");
  }

  private releaseCommand(action: string, args: string[]) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        draft: { type: "boolean" },
        prerelease: { type: "boolean" },
        yes: { type: "boolean" },
        "cleanup-tag": { type: "boolean" },
        latest: { type: "string" },
        limit: { type: "string" },
        json: { type: "string" },
        jq: { type: "string" },
        target: { type: "string" },
        title: { type: "string" },
        notes: { type: "string" },
        "notes-file": { type: "string" },
      },
      strict: action !== "edit",
    });
    const [tag, ...paths] = positionals;
    switch (action) {
      case "list":
        return JSON.stringify(
          this.releases.map((release) => ({ tagName: release.tag, isDraft: release.draft })),
        );
      case "view": {
        const release = this.release(tag);
        if (values.jq) return release.publishedAt + "\n";
        return JSON.stringify({
          databaseId: release.id,
          isDraft: release.draft,
          isPrerelease: release.prerelease,
          targetCommitish: release.commit,
          assets: release.assets,
        });
      }
      case "create": {
        this.refuseOtherWorkflows(String(values.target));
        const notes = values["notes-file"]
          ? readFileSync(String(values["notes-file"]), "utf8")
          : String(values.notes);
        const release: Release = {
          id: ++this.lastId,
          tag,
          draft: true,
          prerelease: !!values.prerelease,
          latest: String(values.latest),
          commit: String(values.target),
          notes,
          publishedAt: "",
          assets: [],
        };
        this.releases.push(release);
        for (const path of paths) this.attach(release, path);
        if (!values.draft) this.makePublic(release);
        return "";
      }
      case "edit": {
        const release = this.release(tag);
        if (!args.includes("--draft=false")) throw new Error("Unexpected edit");
        release.latest = String(values.latest);
        this.makePublic(release);
        return "";
      }
      case "upload":
        for (const path of paths) this.attach(this.release(tag), path);
        return "";
      case "delete":
        this.releases.splice(this.releases.indexOf(this.release(tag)), 1);
        if (values["cleanup-tag"]) this.removeTag(tag);
        return "";
      default:
        throw new Error("Unexpected release command");
    }
  }

  private makePublic(release: Release) {
    release.draft = false;
    release.publishedAt = this.now().toISOString();
    if (!this.tags.has(release.tag)) this.tags.set(release.tag, release.commit);
  }

  private api(args: string[]) {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        jq: { type: "string" },
        method: { type: "string", default: "GET" },
        header: { type: "string" },
        paginate: { type: "boolean" },
        "raw-field": { type: "string" },
      },
    });
    const [path] = positionals;
    const route = `${values.method} ${path.replace("repos/{owner}/{repo}/", "")}`;
    if (route.startsWith("GET actions/workflows/check.yml/runs?")) return JSON.stringify(this.runs);
    const [, runId] = /^GET actions\/runs\/(\d+)\/jobs\?/.exec(route) ?? [];
    if (runId) {
      const { jobs } = this.runs.find(({ id }) => id === Number(runId))!;
      return JSON.stringify({ total: jobs.length, jobs });
    }
    if (route === "GET releases/tags/nightly-feed")
      return JSON.stringify(this.release("nightly-feed").assets);
    if (route === "GET git/matching-refs/tags/v")
      return [...this.tags.keys()]
        .filter((tag) => tag.startsWith("v"))
        .map((tag) => `refs/tags/${tag}\n`)
        .join("");
    const [, ref] = /^GET contents\/\.github(?:\?ref=(.+))?$/.exec(route) ?? [];
    if (route.startsWith("GET contents/"))
      return this.otherWorkflows.has(ref ?? "") ? "other\n" : "same\n";
    const [, tag] = /^DELETE git\/refs\/tags\/(.+)$/.exec(route) ?? [];
    if (tag) {
      this.removeTag(tag);
      return "";
    }
    const [, assetId] = /^\w+ releases\/assets\/(\d+)$/.exec(route) ?? [];
    if (assetId) return this.assetCall(values.method, Number(assetId), values["raw-field"]);
    const [, releaseId] = /^DELETE releases\/(\d+)$/.exec(route) ?? [];
    const index = this.releases.findIndex(({ id }) => id === Number(releaseId));
    if (index < 0) throw new Error("Unexpected API call");
    this.releases.splice(index, 1);
    return "";
  }

  private assetCall(method: string, id: number, field = "") {
    const { assets } = this.releases.find((release) =>
      release.assets.some((asset) => asset.id === id),
    )!;
    const asset = assets.find((candidate) => candidate.id === id)!;
    if (method === "GET") return asset.text;
    if (method === "DELETE") assets.splice(assets.indexOf(asset), 1);
    else {
      const name = field.replace(/^name=/, "");
      if (assets.some((other) => other.name === name)) throw new Error("already_exists");
      asset.name = name;
    }
    return "";
  }
}
