import { createHash } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, expect, test } from "vite-plus/test";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
} from "../apps/server/src/test-support";
import type { Outcome } from "../apps/web/src/sessions/project-actions";
import { connectDesktop, live, until, type Desktop } from "./desktop-support";

function value<T>(outcome: Outcome<T>) {
  if (!outcome.ok) throw new Error(outcome.failure.message);
  return outcome.value;
}

afterAll(removeIsolatedEnvironment);

test("the desktop finds a project file and a command, then the fake agent reads the uploaded bytes", async () => {
  const folder = await temporaryFolder();
  let desktop: Desktop | undefined;
  try {
    const home = join(folder.path, "home");
    const data = join(folder.path, "data");
    const projectPath = join(home, "project");
    await mkdir(projectPath, { recursive: true });
    await writeFile(join(projectPath, "notes.txt"), "Notes");
    const server = startTestServer("sessions", ["run", "--data-dir", data], {
      env: { HOME: home, WHALESHARK_TERMINAL_HOST: "detached" },
    });
    await server.waitForLog(/^Listening on /m);
    desktop = connectDesktop(join(data, "server.sock"));
    await live(desktop);
    const { source } = desktop;
    const project = value(await source.addProject(await realpath(projectPath))).id;
    await until(
      () => source.getState()?.projects.some((entry) => entry.id === project) === true,
      "the project",
    );
    value(await source.setProjectTrust(project, "trusted"));
    expect(value(await source.findFiles({ project }, "not"))).toEqual({
      paths: ["notes.txt"],
      complete: true,
    });
    const start = await source.startSession({
      agent: "fake",
      project,
      text: "/echo hi",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    if (start.outcome !== "started") throw new Error(start.failure.message);
    const { session } = start;
    const done = () =>
      source.getState()?.sessions.find((entry) => entry.id === session)?.state === "done";
    await until(done, "the echo turn", 60000);
    expect(value(await source.listCommands(session))).toMatchObject({
      known: true,
      commands: expect.arrayContaining([expect.objectContaining({ name: "echo" })]),
    });
    expect(value(await source.findFiles({ session }, "not")).paths).toEqual(["notes.txt"]);
    const image = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const file = Buffer.from("Hello from the desktop");
    const { signal } = new AbortController();
    const picture = value(await source.upload("dot.png", image, signal));
    const note = value(await source.upload("message.txt", file, signal));
    expect(picture.kind).toBe("image");
    expect(note.kind).toBe("file");
    const hashes = [image, file].map((bytes) => createHash("sha256").update(bytes).digest("hex"));
    let reply = "";
    const unfollow = source.subscribeTimeline(session, {
      item(item) {
        if (item.kind === "agent" && !item.streaming) reply = item.text;
      },
      reload(page) {
        for (const item of page.items)
          if (item.kind === "agent" && !item.streaming) reply = item.text;
      },
    });
    value(await source.send(session, "attachments", "start", [picture.id, note.id]));
    await until(
      () => done() && hashes.every((hash) => reply.includes(hash)),
      "both attachment hashes",
      60000,
    );
    unfollow();
    const { items } = await source.fetchTimeline(session);
    expect(items.find((item) => item.kind === "user" && item.text === "attachments")).toMatchObject(
      { attachments: [picture, note] },
    );
    expect(items.some((item) => item.kind === "agent" && item.text === "hi")).toBe(true);
  } finally {
    desktop?.close();
    killStartedServers();
    await folder.remove();
  }
}, 150000);
