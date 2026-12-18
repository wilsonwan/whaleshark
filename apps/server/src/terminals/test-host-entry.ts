import { runHost } from "./host.ts";

const [version, ...args] = process.argv.slice(2);
await runHost(args, { hostProtocol: Number(version) });
