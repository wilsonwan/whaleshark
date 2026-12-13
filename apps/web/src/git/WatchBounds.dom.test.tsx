import { deferred } from "../test/agents";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { test, expect, vi } from "vite-plus/test";
import { SourceProvider } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { liveSource } from "../test/server";
import { project, session } from "../test/sessions";
import { Watch, type WatchTarget } from "./Watch";

const repository = { forge: "github", owner: "a", name: "b" } as const;
const params = { session: "s", number: 1, on: true, repository };
const max = {
  session: "😀".repeat(200),
  number: 2147483647,
  repository: { forge: "github", owner: "😀".repeat(39), name: "😀".repeat(100) },
  on: true,
} as const;

test("watch checks the method bounds before dispatch, including code points", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const send = vi.spyOn(source, "watch");
  const { rerender } = render(<></>);
  const draw = (value: {
    session: string;
    number: number;
    repository: WatchTarget["repository"];
  }) => {
    const { number, session: id, repository } = value;
    source.put({
      sessions: [
        session(id, {
          pullRequest: {
            number,
            state: "open",
            checks: "none",
            failed: 0,
            pending: 0,
            watch: null,
          },
        }),
      ],
    });
    const row = source.getState()!.sessions.find((s) => s.id === id)!;
    rerender(
      <SourceProvider source={source}>
        <Watch
          session={row}
          target={{
            number,
            state: "open",
            repository,
            current: () => true,
            identity: source,
            refresh: vi.fn(),
          }}
        />
      </SourceProvider>,
    );
  };
  for (const value of [params, max]) {
    draw(value);
    await act(async () => {
      fireEvent.click(screen.getByRole("switch"));
    });
    expect(send).toHaveBeenLastCalledWith(value);
  }
  for (const change of [
    { session: "" },
    { session: max.session + "x" },
    { number: 0 },
    { number: max.number + 1 },
    { number: 1.1 },
    { repository: null },
    ...[
      { owner: "" },
      { owner: max.repository.owner + "x" },
      { name: "" },
      { name: max.repository.name + "x" },
      { forge: "other" as "github" },
    ].map((fields) => ({ repository: { ...max.repository, ...fields } })),
  ]) {
    draw({ ...params, ...change });
    expect(screen.queryByRole("switch")).toBeNull();
  }
  expect(send).toHaveBeenCalledTimes(2);
});

test("the session transport binds its 45 second write and never retries a lost reply", async () => {
  const { source, fake } = await liveSource();
  const method = "pullRequests.watch";
  expect(await source.watch({ ...params, number: 0 })).toMatchObject({
    ok: false,
    failure: { code: "invalid_params" },
  });
  for (const reason of ["timeout", "invalid", "connection_lost", "not_connected"] as const) {
    const result = source.watch(params);
    expect(fake.requests).toMatchObject([
      { method, params, options: { connection: 1, timeoutMs: 45000 } },
    ]);
    fake.replyTo(method, { outcome: "failure", reason });
    expect(await result).toMatchObject({
      ok: false,
      failure: { code: reason === "not_connected" ? reason : "uncertain" },
    });
    expect(fake.waiting()).toEqual([]);
  }
  const wrong = source.watch(params);
  fake.replyTo(method, { outcome: "result", connection: 2, result: { watch: null } });
  expect(await wrong).toMatchObject({ ok: false, failure: { code: "uncertain" } });
  const error = source.watch(params);
  fake.replyTo(method, { outcome: "error", code: "limit_reached", message: "Full." });
  expect(await error).toEqual({ ok: false, failure: { code: "limit_reached", message: "Full." } });
  source.close();
  expect(await source.watch(params)).toMatchObject({
    ok: false,
    failure: { code: "not_connected" },
  });
  expect(fake.waiting()).toEqual([]);
});

test("a replacement source retires a request even if the original source returns with the same row", async () => {
  const pullRequest = {
    number: 1,
    state: "open",
    checks: "none",
    pending: 0,
    failed: 0,
    watch: null,
  } as const;
  const make = () =>
    createMockSource({ projects: [project("p1")], sessions: [session("s", { pullRequest })] });
  const first = make();
  const second = make();
  const reply = deferred<Awaited<ReturnType<typeof first.watch>>>();
  const send = vi.spyOn(first, "watch").mockReturnValue(reply.promise);
  const target = {
    number: 1,
    state: "open",
    repository,
    current: () => true,
    identity: first,
    refresh: vi.fn(),
  };
  const draw = (source: typeof first) => (
    <SourceProvider source={source}>
      <Watch session={source.getState()!.sessions[0]!} target={target} />
    </SourceProvider>
  );
  const { rerender } = render(draw(first));
  fireEvent.click(screen.getByRole("switch"));
  expect(send).toHaveBeenCalledOnce();
  rerender(draw(second));
  expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
  rerender(draw(first));
  await act(async () =>
    reply.resolve({ ok: false, failure: { message: "Old source.", code: "forge_conflict" } }),
  );
  expect(target.refresh).not.toHaveBeenCalled();
  expect(screen.queryByText("Old source.")).toBeNull();
});

test("the sample rejects absent, archived, changed and closed links without modifying them", async () => {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  const pullRequest = {
    number: 1,
    state: "open",
    checks: "none",
    pending: 0,
    failed: 0,
    watch: null,
  } as const;
  for (const [row, code] of [
    [undefined, "not_found"],
    [session("s", { pullRequest, archivedAt: 1 }), "session_archived"],
    [session("s", { pullRequest: { ...pullRequest, number: 2 } }), "forge_conflict"],
    [session("s", { pullRequest: { ...pullRequest, state: "closed" } }), "pull_request_closed"],
    [session("s", { pullRequest: { ...pullRequest, state: "merged" } }), "pull_request_closed"],
  ] as const) {
    if (row) source.put({ sessions: [row] });
    const before = source.getState();
    expect(await source.watch(params)).toMatchObject({ ok: false, failure: { code } });
    expect(source.getState()).toBe(before);
  }
});
