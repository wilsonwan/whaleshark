import { join } from "node:path";
import type { MethodName, Params, Result } from "@whaleshark/protocol";
import { onTestFinished } from "vite-plus/test";
import { testGitEnvironment } from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { migrations } from "./migrations.ts";
import { privateRoot } from "./private-folders.ts";
import { setupConnection, setupHandlers } from "./test-connection.ts";
import { databaseAtVersion, dataDir, home, root } from "./test-session-server.ts";
import { TestClock, testAdapter } from "./test-sessions.ts";

export async function privateFileServer() {
  const db = await databaseAtVersion(migrations.length);
  const env = testGitEnvironment(root);
  const stops: (() => Promise<void>)[] = [];
  const connect = () => {
    const handlers = setupHandlers({
      db,
      dataDir,
      home,
      adapters: [testAdapter("test").adapter],
      sessionClock: new TestClock(),
      environment: async () => env,
      onStop: (stop) => stops.push(stop),
    });
    const peer = setupConnection({ handlers });
    peer.hello();
    return peer;
  };
  let peer = connect();
  const stop = async () => {
    peer.connection.closed();
    await Promise.all(stops.splice(0).map((close) => close()));
  };
  onTestFinished(async () => {
    await stop();
    db.close();
  });
  const restart = async () => {
    await stop();
    peer = connect();
  };
  let last = 0;
  const call = async <M extends MethodName>(method: M, params: Params<M>) => {
    const id = ++last;
    peer.request(id, method, params);
    const { error, result } = await peer.reply(id);
    if (error) throw new MethodError(error.code, error.message);
    return result as Result<M>;
  };
  const start = async () => {
    const { session } = await call("sessions.start", { project: "no-folder", agent: "test" });
    const project = session.data.project;
    return { path: join(privateRoot(dataDir), project), project, session: session.id };
  };
  return { call, start, restart };
}
