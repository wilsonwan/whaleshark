import type { ForgePullRequest } from "@whaleshark/protocol";
import { record, text } from "./forge-github-fields.ts";
import { nodes, nullable, number, pullState } from "./forge-github-map.ts";

type Layer = NonNullable<ForgePullRequest["chain"]>[number];
type Branches = Layer & { head: string; base: string };
type Node = Record<string, unknown>;

const limit = 10;
const fields = "number title state isDraft headRefName baseRefName isCrossRepository";
const filters = "states:[OPEN,MERGED], orderBy:{field:CREATED_AT,direction:DESC}";
export const chainFields = `defaultBranchRef { name }
  recent: pullRequests(first:100, ${filters}) { pageInfo { hasNextPage } nodes { ${fields} } }`;

function branches(data: Node, scrub?: (value: string) => string): Branches | null {
  if (data.isCrossRepository !== false || data.state === "CLOSED") return null;
  const head = text(data.headRefName, 255, true, scrub);
  const base = text(data.baseRefName, 255, true, scrub);
  if (!head || !base || head !== data.headRefName || base !== data.baseRefName) return null;
  return {
    number: number(data.number),
    title: text(data.title, 300, false, scrub),
    state: pullState(data),
    head,
    base,
  };
}

export function pullChain(repo: Node, current: Node, scrub?: (value: string) => string) {
  const here = branches(current, scrub);
  if (!here || !repo.recent) return;
  const main = nullable(repo.defaultBranchRef, record)?.name;
  const truncated = record(record(repo.recent).pageInfo).hasNextPage === true;
  const layers = [here];
  const known = new Map<number, Branches>();
  function include(connection: unknown) {
    for (const node of nodes(connection, 100)) {
      const layer = nullable(node, () => branches(node, scrub));
      if (layer) known.set(layer.number, layer);
    }
  }
  include(repo.recent);
  const searched = new Set<string>();

  function extend(below: boolean) {
    while (layers.length < limit) {
      const ref = below ? layers[0]!.base : layers.at(-1)!.head;
      if (ref === main) return;
      const candidate = [...known.values()].find((p) => (below ? p.head : p.base) === ref);
      if (!candidate) {
        if (truncated && !searched.has(ref)) return ref;
        return;
      }
      if (layers.some((p) => p.number === candidate.number)) return;
      if (below) layers.unshift(candidate);
      else layers.push(candidate);
    }
  }

  function lookup() {
    const parent = extend(true);
    const child = extend(false);
    if (layers.length === limit || (!parent && !child)) return;
    const variables = { ...(parent && { parent }), ...(child && { child }) };
    const declarations = Object.keys(variables)
      .map((key) => `, $${key}:String!`)
      .join("");
    const selection = Object.keys(variables)
      .map((key) => {
        const filter = key === "parent" ? "headRefName:$parent" : "baseRefName:$child";
        return `${key}: pullRequests(first:100, ${filters}, ${filter}) { nodes { ${fields} } }`;
      })
      .join("\n");
    return {
      variables,
      declarations,
      selection,
      read(data: Node) {
        for (const [key, ref] of Object.entries(variables)) {
          searched.add(ref);
          if (data[key]) include(data[key]);
        }
      },
    };
  }
  return {
    lookup,
    result: () =>
      layers.length < 2
        ? {}
        : { chain: layers.map(({ number, title, state }) => ({ number, title, state })) },
  };
}
