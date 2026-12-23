import type { ListedComputer, MethodName } from "@whaleshark/protocol";
import type { AskedEvent, Link, Links } from "./links";

export const listed = (index: number, name: string): ListedComputer => ({
  id: `${index}f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10`,
  name,
  user: "ada",
  addresses: [{ address: `192.0.2.${index}`, port: 22 }],
  hostKeys: [{ type: "ssh-ed25519", encoded: `KEY${index}` }],
});

type Answer = (params: never) => object | undefined;

/** Connections of an app, whose servers answer as the test says. */
export function testLinks() {
  const open: Link[] = [];
  const changes = new Set<() => void>();
  const events = new Set<(link: Link, event: AskedEvent) => void>();
  const asked: { machine: string; method: MethodName; params: unknown }[] = [];
  let old = false;
  const links: Links = {
    follow: () => () => {},
    close: () => {},
    all: () => [...open],
    get: (machine) => open.find((link) => link.machine === machine),
    hasOld: () => old,
    onChange(listener) {
      changes.add(listener);
      return () => void changes.delete(listener);
    },
    onAsked(listener) {
      events.add(listener);
      return () => void events.delete(listener);
    },
  };
  const change = () => {
    for (const listener of changes) listener();
  };
  return {
    links,
    asked,
    change,
    /** What was asked of a server, by method. */
    of: (method: MethodName) => asked.filter((one) => one.method === method),
    hasOld: () => (old = true),
    add: (computer: ListedComputer, answers: Partial<Record<MethodName, Answer>> = {}): Link => {
      const link: Link = {
        machine: computer.name,
        computer,
        requests: [],
        request: async (method, params) => {
          asked.push({ machine: computer.name, method, params });
          const answer = answers[method];
          return (answer ? answer(params as never) : {}) as never;
        },
      };
      open.push(link);
      change();
      return link;
    },
    drop: (link: Link) => {
      open.splice(open.indexOf(link), 1);
      change();
    },
    tell: (link: Link, event: AskedEvent) => {
      for (const listener of events) listener(link, event);
    },
  };
}
