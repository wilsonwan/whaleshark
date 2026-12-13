import { showView } from "../history/history";
import { WatchProvider, WatchActions } from "../sessions/watch-actions";
import { ok } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { test, expect, vi } from "vite-plus/test";
import { SourceProvider } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { connectedState, liveSource } from "../test/server";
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
            verify: async () => ok(true),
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
    verify: async () => ok(true),
    refresh: vi.fn(),
  };
  const draw = (source: typeof first) => (
    <SourceProvider source={source}>
      <Watch session={source.getState()!.sessions[0]!} target={target} />
    </SourceProvider>
  );
  const { rerender } = render(draw(first));
  await act(async () => {
    fireEvent.click(screen.getByRole("switch"));
  });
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

const link = {
  number: 1,
  state: "open",
  checks: "none",
  pending: 0,
  failed: 0,
  watch: null,
} as const;
function fixture() {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s", { pullRequest: link }), session("t", { pullRequest: link })],
  });
  const target = {
    state: "open",
    number: 1,
    repository,
    current: () => true,
    refresh: vi.fn(),
    identity: source,
    verify: async () => ok(true),
  };
  const [row, other] = source.getState()!.sessions;
  return { source, target, row: row!, other: other! };
}

test("only a valid raw id on both the row and source machine can dispatch", async () => {
  const { source, target, row } = fixture();
  source.forMachine = () => source;
  source.machineId = "local";
  const send = vi.spyOn(source, "watch").mockResolvedValue({ ok: true, value: { watch: null } });
  const { rerender } = render(<></>);
  const draw = (id: string, machine: string) => {
    source.put({ sessions: [{ ...row, id, machine }] });
    rerender(
      <SourceProvider source={source}>
        <Watch session={source.getState()!.sessions.find((s) => s.id === id)!} target={target} />
      </SourceProvider>,
    );
  };
  for (const [id, machine] of [
    ["local/a", "different"],
    ["0123456789ab/a", "0123456789ab"],
    ["local/" + max.session + "a", "local"],
    ["s", "local"],
  ] as const) {
    draw(id, machine);
    expect(screen.queryByRole("switch")).toBeNull();
  }
  draw("local/" + max.session, "local");
  await act(async () => {
    fireEvent.click(screen.getByRole("switch"));
  });
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...params, session: "local/" + max.session });
});

test("an unready session connection disables the control independently of the Git connection", async () => {
  const { source, target, row } = fixture();
  source.getConnection = () => ({
    source: "server",
    state: connectedState(1),
    machine: "local",
    live: false,
    tooOld: false,
  });
  const send = vi.spyOn(source, "watch");
  render(
    <SourceProvider source={source}>
      <Watch session={row} target={target} />
    </SourceProvider>,
  );
  const button = screen.getByRole("switch");
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(send).not.toHaveBeenCalled();
});

test("the pending lock rejects a duplicate synchronously and releases only its own source, connection and session", () => {
  const { source, row, other } = fixture();
  const base = { source, session: row, connection: source.getConnection(), link: "link", on: true };
  let actions!: NonNullable<React.ContextType<typeof WatchActions>>;
  render(
    <WatchProvider>
      <WatchActions.Consumer>
        {(value) => {
          actions = value!;
          return null;
        }}
      </WatchActions.Consumer>
    </WatchProvider>,
  );
  const variants = [
    base,
    { ...base, source: fixture().source },
    { ...base, connection: { ...base.connection } },
    { ...base, session: other },
  ];
  const finish: Array<() => void> = [];
  act(() => {
    for (const variant of variants) {
      const release = actions.begin(variant);
      expect(release).toBeTypeOf("function");
      finish.push(release!);
      expect(actions.begin({ ...variant, link: "another" })).toBeUndefined();
    }
  });
  expect(actions.pending).toEqual(variants);
  act(() => finish[2]!());
  expect(actions.pending).toEqual([variants[0], variants[1], variants[3]]);
});

test("a busy switch shows the requested position only for its link, connection and session", async () => {
  const { source, row, other, target } = fixture();
  let connection = source.getConnection();
  source.getConnection = () => connection;
  const held = deferred<Awaited<ReturnType<typeof source.watch>>>();
  const send = vi.spyOn(source, "watch").mockReturnValue(held.promise);
  const draw = (session = row, repo: WatchTarget["repository"] = repository) => (
    <SourceProvider source={source}>
      <Watch session={session} target={{ ...target, repository: repo }} />
    </SourceProvider>
  );
  const { rerender } = render(draw());
  const button = () => screen.getByRole("switch");
  await act(async () => {
    fireEvent.click(button());
  });
  expect(button().getAttribute("aria-checked")).toBe("true");
  rerender(draw(row, { ...repository, name: "replacement" }));
  expect(button().getAttribute("aria-checked")).toBe("false");
  expect(button().getAttribute("aria-disabled")).toBe("true");
  rerender(draw(other));
  expect(button().getAttribute("aria-disabled")).not.toBe("true");
  connection = { ...connection };
  rerender(draw());
  expect(button().getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => {
    fireEvent.click(button());
  });
  expect(send).toHaveBeenCalledTimes(2);
  await act(async () => held.resolve({ ok: true, value: { watch: null } }));
});

test.each(["unmount", "visit", "replacement"])(
  "a %s during link verification retires the send",
  async (change) => {
    const { source, row, target } = fixture();
    const held = deferred<Awaited<ReturnType<NonNullable<WatchTarget["verify"]>>>>();
    const send = vi.spyOn(source, "watch");
    const verify = vi.fn(() => held.promise);
    const { unmount } = render(
      <SourceProvider source={source}>
        <Watch session={row} target={{ ...target, verify }} />
      </SourceProvider>,
    );
    fireEvent.click(screen.getByRole("switch"));
    expect(verify).toHaveBeenCalledOnce();
    if (change === "unmount") unmount();
    if (change === "visit") showView({ kind: "session", id: "different" });
    if (change === "replacement") source.put({ sessions: [{ ...row, archivedAt: 2 }] });
    await act(async () => held.resolve({ ok: true, value: true }));
    expect(send).not.toHaveBeenCalled();
  },
);

test("a refused lock does not even start verification", () => {
  const { source, row, target } = fixture();
  const verify = vi.fn();
  const begin = vi.fn(() => undefined);
  render(
    <SourceProvider source={source}>
      <WatchActions.Provider value={{ pending: [], begin }}>
        <Watch session={row} target={{ ...target, verify }} />
      </WatchActions.Provider>
    </SourceProvider>,
  );
  fireEvent.click(screen.getByRole("switch"));
  expect(begin).toHaveBeenCalledOnce();
  expect(verify).not.toHaveBeenCalled();
});

test("watch requires a live directory and loses a reply when the server connection changes", async () => {
  const { fake, source } = await liveSource();
  const reply = source.watch(params);
  fake.setState(connectedState(2));
  fake.replyTo("pullRequests.watch", { outcome: "result", connection: 1, result: { watch: null } });
  expect(await reply).toMatchObject({ ok: false, failure: { code: "uncertain" } });
  expect(await source.watch(params)).toMatchObject({
    ok: false,
    failure: { code: "not_connected" },
  });
  expect(fake.waiting()).not.toContain("pullRequests.watch");
  source.close();
});
