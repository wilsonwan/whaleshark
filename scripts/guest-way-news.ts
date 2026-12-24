import { readGoModules, type GoModule } from "./licences/go-modules.ts";

const day = 24 * 60 * 60 * 1000;
/** As long as `minimumReleaseAge` in pnpm-workspace.yaml makes a new package wait. */
const waitingTime = 3 * day;
const timeoutMs = 30_000;

export type Ask = (url: string, body?: object) => Promise<unknown>;

async function askOverHttps(url: string, body?: object): Promise<unknown> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

const numbers = (version: string) => version.split(".").map(Number);

function isNewer(version: string, than: string): boolean {
  const [a, b] = [numbers(version), numbers(than)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at]! > (b[at] ?? 0);
}

async function goNews(version: string, ask: Ask): Promise<string[]> {
  const supported = ((await ask("https://go.dev/dl/?mode=json")) as { version: string }[]).map(
    (release) => release.version.replace(/^go/, ""),
  );
  const line = version.split(".").slice(0, 2).join(".");
  const newest = supported.find((each) => each.startsWith(`${line}.`));
  if (newest === undefined)
    return [`Go ${line} gets no repairs any more. The supported ones are ${supported.join(", ")}.`];
  return isNewer(newest, version) ? [`Go ${newest} repairs ${version}.`] : [];
}

/** Tailscale repairs only its newest release, and lists few of its repairs as security notices. */
async function tailscaleNews(version: string, ask: Ask, now: number): Promise<string[]> {
  const { Version, Time } = (await ask("https://proxy.golang.org/tailscale.com/@latest")) as {
    Version: string;
    Time: string;
  };
  const newest = Version.replace(/^v/, "");
  if (!isNewer(newest, version) || now - Date.parse(Time) < waitingTime) return [];
  return [`Tailscale ${newest} is newer than ${version}.`];
}

async function notices(modules: readonly GoModule[], ask: Ask): Promise<string[]> {
  const queries = modules.map(({ name, version }) => ({
    package: { ecosystem: "Go", name: name === "Go" ? "stdlib" : name },
    version,
  }));
  const { results } = (await ask("https://api.osv.dev/v1/querybatch", { queries })) as {
    results: { vulns?: { id: string }[] }[];
  };
  if (results.length !== modules.length) throw new Error("Not every module has an answer");
  return results.flatMap(({ vulns = [] }, index) =>
    vulns.map(({ id }) => {
      const { name, version } = modules[index]!;
      return `${name} ${version} has the notice https://pkg.go.dev/vuln/${id}`;
    }),
  );
}

/** What is wrong with the versions that the way for guests is built from, a line for each. */
export async function wayNews(
  modules: readonly GoModule[] = readGoModules(),
  ask: Ask = askOverHttps,
  now: number = Date.now(),
): Promise<string[]> {
  const versionOf = (name: string) => {
    const found = modules.find((module) => module.name === name);
    if (!found) throw new Error(`${name} is not in the list of modules`);
    return found.version;
  };
  const all = await Promise.all([
    goNews(versionOf("Go"), ask),
    tailscaleNews(versionOf("tailscale.com"), ask, now),
    notices(modules, ask),
  ]);
  return all.flat();
}
