import { forgeSignInFeature } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { connectedState, flush, liveSource, result } from "../test/server";
import { waitingForCode } from "../test/sign-in";
import { startSignIn, type Progress } from "./sign-in";

const run = "6f1c7a52-3f0e-4c57-9d2b-8a4e5b7c9d10";

async function server(features = [forgeSignInFeature]) {
  const { fake, source } = await liveSource();
  fake.setState(connectedState(2, "0.0.0", features));
  await flush();
  fake.subscribed(2, { epoch: "e1", seq: 1, reset: false, entities: [] });
  await flush();
  return { fake, source };
}

test("a server without the feature does not offer the sign-in", async () => {
  const older = await server([]);
  expect(older.source.forgeSignIn()).toBeNull();
  expect(startSignIn(older.source, true, () => {})).toBeNull();
  const { source } = await server();
  expect(source.forgeSignIn()).not.toBeNull();
});

test("only the forge and the choice for Git are sent, and only its own run is shown", async () => {
  const { fake, source } = await server();
  const shown: Progress[] = [];
  startSignIn(source, false, (progress) => shown.push(progress));
  expect(fake.requests.at(-1)).toMatchObject({
    method: "forge.signIn",
    params: { forge: "github", git: false },
  });
  const emit = (id: string, change: object, connection = 2) =>
    fake.emit({
      kind: "event",
      connection,
      name: "forge.signInChanged",
      data: { run: id, change },
    } as never);
  emit(run, { state: "getting-tool", percent: 100 });
  emit(run, waitingForCode);
  fake.replyTo("forge.signIn", result({ run }, 2));
  await flush();
  emit("7f1c7a52-3f0e-4c57-9d2b-8a4e5b7c9d10", { state: "stopped" });
  emit(run, { state: "timed-out" }, 1);
  emit(run, { state: "signed-in", login: "octocat", git: "left-alone" });
  emit(run, { state: "stopped" });
  expect(shown).toEqual([
    { state: "starting" },
    { state: "getting-tool", percent: 100 },
    waitingForCode,
    { state: "signed-in", login: "octocat", git: "left-alone" },
  ]);
});

test("a lost connection ends the sign-in", async () => {
  const { fake, source } = await server();
  const shown: Progress[] = [];
  startSignIn(source, true, (progress) => shown.push(progress));
  fake.replyTo("forge.signIn", result({ run }, 2));
  await flush();
  fake.setState({ ...connectedState(3), state: "connecting" } as never);
  await flush();
  expect(shown.at(-1)).toEqual({ state: "lost" });
  expect(source.forgeSignIn()).toBeNull();
});

test("leaving before the server answers stops the run it then names", async () => {
  const { fake, source } = await server();
  const shown: Progress[] = [];
  startSignIn(source, true, (progress) => shown.push(progress))?.leave();
  fake.replyTo("forge.signIn", result({ run }, 2));
  await flush();
  expect(fake.requests.at(-1)).toMatchObject({ method: "forge.signInStop", params: { run } });
  expect(shown).toEqual([{ state: "starting" }]);
});
