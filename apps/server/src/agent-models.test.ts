import {
  encodeMessage,
  maxFrameLength,
  maxModels,
  type AddedModel,
  type AgentModel,
  type AgentState,
  withAddedModels,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AgentCheck, ReportedModel } from "./adapter.ts";
import {
  AgentModels,
  agentsWithOtherModels,
  listingFailedText,
  listModelsMs,
  loggedModelDrops,
  modelsCacheMs,
  recentModelsMs,
} from "./agent-models.ts";
import { MethodError } from "./method-error.ts";
import { TestClock, testAdapter, testModels } from "./test-sessions.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(capabilities = {}, added: AddedModel[] = []) {
  const clock = new TestClock();
  const logs: string[] = [];
  const none: string[] = [];
  const agent = testAdapter("test", undefined, capabilities);
  const health: { state: AgentState } = { state: "ready" };
  const models = new AgentModels({
    check: async (): Promise<AgentCheck> =>
      health.state === "ready"
        ? { state: "ready", version: null }
        : { state: health.state, version: null, message: "The agent is missing" },
    environment: () => Promise.resolve({ PATH: "/usr/bin" }),
    clock,
    log: (line) => logs.push(line),
    added: () => added,
    noModels: (id) => none.push(id),
  });
  return { clock, logs, none, health, models, ...agent };
}

async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

function model(id: string, fields: Record<string, unknown> = {}): ReportedModel {
  return {
    id,
    name: `Model ${id}`,
    description: null,
    default: false,
    thinkingLevels: [],
    defaultThinkingLevel: null,
    ...fields,
  };
}

async function settles(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await tick();
  return settled;
}

describe("listing an agent's models", () => {
  test("setup can invalidate a cached model listing immediately", async () => {
    const { models, adapter, listings } = setup();
    await models.list(adapter);
    models.forget(adapter.id);
    await models.list(adapter);
    expect(listings).toHaveLength(2);
  });
  test("gives the agent's models in its order, after its check", async () => {
    const { models, adapter, listings } = setup();
    expect(await models.list(adapter)).toEqual(testModels);
    expect(listings).toHaveLength(1);
  });

  test("an empty list is told once per listing, unless a model was added by id", async () => {
    const { models, adapter, listing, none } = setup();
    await models.list(adapter);
    expect(none).toEqual([]);
    listing.models = [];
    models.forget(adapter.id);
    await models.list(adapter);
    await models.list(adapter);
    expect(none).toEqual(["test"]);
    const added = setup({}, [{ id: "mine", name: "Mine" }]);
    added.listing.models = [];
    await added.models.list(added.adapter);
    expect(added.none).toEqual([]);
  });

  test("an agent that offers no choice of model is unsupported, and is never listed", async () => {
    const { models, adapter, listings } = setup({ models: false });
    expect(await refusal(models.list(adapter))).toEqual({
      code: "unsupported",
      message: 'The agent "test" offers no choice of model',
    });
    expect(listings).toHaveLength(0);
  });

  test("an agent that is not ready is unavailable, and is never listed", async () => {
    const { models, adapter, listings, health } = setup();
    health.state = "missing";
    expect(await refusal(models.list(adapter))).toEqual({
      code: "agent_unavailable",
      message: "The agent is missing",
    });
    expect(listings).toHaveLength(0);
  });

  test("a list is kept for 10 minutes", async () => {
    const { models, adapter, listings, clock } = setup();
    await models.list(adapter);
    clock.advance(modelsCacheMs - 1);
    await models.list(adapter);
    expect(listings).toHaveLength(1);
    clock.advance(1);
    await models.list(adapter);
    expect(listings).toHaveLength(2);
  });

  test("models are listed again after the clock was put back", async () => {
    const { models, adapter, listings, clock } = setup();
    await models.list(adapter);
    clock.jump(-1);
    await models.list(adapter);
    expect(listings).toHaveLength(2);
  });

  test("a request for a recent list takes one of up to a minute, and lists again after it", async () => {
    const { models, adapter, listings, clock } = setup();
    await models.list(adapter);
    clock.advance(recentModelsMs - 1);
    await models.list(adapter, "recent");
    expect(listings).toHaveLength(1);
    clock.advance(1);
    await models.list(adapter);
    expect(listings).toHaveLength(1);
    await models.list(adapter, "recent");
    expect(listings).toHaveLength(2);
  });

  test("a request for the list of now skips the kept one, which others then get", async () => {
    const { models, adapter, listing, listings } = setup();
    await models.list(adapter);
    listing.models = [model("new")];
    expect(await models.list(adapter)).toEqual(testModels);
    expect(await models.list(adapter, "now")).toEqual([model("new")]);
    expect(await models.list(adapter)).toEqual([model("new")]);
    expect(listings).toHaveLength(2);
  });

  test("while a list is read again, the kept one still answers, and stays when the reading fails", async () => {
    const { models, adapter, listing } = setup();
    await models.list(adapter);
    let fail = (_: Error) => {};
    listing.hold = new Promise((_, reject) => (fail = reject));
    const again = refusal(models.list(adapter, "now"));
    await tick();
    await models.checkChoice(adapter, "small", null);
    expect(await models.list(adapter)).toEqual(testModels);
    fail(new Error("no network"));
    expect((await again).code).toBe("agent_unavailable");
    expect(await models.list(adapter)).toEqual(testModels);
  });

  test("a listing that runs while the agent is forgotten is not kept, and says nothing of the sign-in", async () => {
    const { models, adapter, listing, listings, none } = setup();
    let release = () => {};
    listing.hold = new Promise((resolve) => (release = resolve));
    listing.models = [];
    const before = models.list(adapter);
    await tick();
    models.forget(adapter.id);
    listing.hold = undefined;
    listing.models = [model("new")];
    expect(await models.list(adapter)).toEqual([model("new")]);
    listing.models = [];
    release();
    await before;
    expect(await models.list(adapter)).toEqual([model("new")]);
    expect(listings).toHaveLength(2);
    expect(none).toEqual([]);
  });

  test("ten requests at once share one listing", async () => {
    const { models, adapter, listings, listing } = setup();
    let release = () => {};
    listing.hold = new Promise((resolve) => (release = resolve));
    const all = Promise.all(Array.from({ length: 10 }, () => models.list(adapter)));
    await tick();
    release();
    expect(await all).toEqual(Array.from({ length: 10 }, () => testModels));
    expect(listings).toHaveLength(1);
  });

  test("the listings of different agents run at once", async () => {
    const one = setup();
    const two = testAdapter("two");
    let release = () => {};
    one.listing.hold = new Promise((resolve) => (release = resolve));
    const first = one.models.list(one.adapter);
    expect(await one.models.list(two.adapter)).toEqual(testModels);
    release();
    expect(await first).toEqual(testModels);
  });

  test("a listing that passes 30 seconds times out, is aborted, and is not kept", async () => {
    const { models, adapter, listings, listing, clock, logs } = setup();
    listing.hold = new Promise(() => {});
    const hanging = models.list(adapter);
    await tick();
    clock.advance(listModelsMs - 1);
    expect(await settles(hanging)).toBe(false);
    clock.advance(1);
    expect(await refusal(hanging)).toEqual({
      code: "timed_out",
      message: "The agent did not list its models within 30 seconds",
    });
    expect(listings[0]?.signal.aborted).toBe(true);
    expect(logs).toEqual([
      "The listing of the models of the agent test did not finish within 30 seconds",
    ]);
    listing.hold = undefined;
    expect(await models.list(adapter)).toEqual(testModels);
    expect(listings).toHaveLength(2);
  });

  test("a failed listing is unavailable, logged, and not kept", async () => {
    const { models, adapter, listings, listing, logs } = setup();
    listing.failure = new Error("the agent broke");
    expect(await refusal(models.list(adapter))).toEqual({
      code: "agent_unavailable",
      message: listingFailedText,
    });
    expect(logs).toEqual(['The listing of the models of the agent test failed: "the agent broke"']);
    listing.failure = undefined;
    expect(await models.list(adapter)).toEqual(testModels);
    expect(listings).toHaveLength(2);
  });

  test("the first 100 models of 150 are kept", async () => {
    const { models, adapter, listing } = setup();
    listing.models = Array.from({ length: 150 }, (_, index) => model(`model-${index}`));
    const listed = await models.list(adapter);
    expect(listed.map((kept) => kept.id)).toEqual(
      Array.from({ length: 100 }, (_, index) => `model-${index}`),
    );
  });

  test("a model that breaks a rule is dropped and logged, and the rest are kept", async () => {
    const { models, adapter, listing, logs } = setup();
    listing.models = [
      model("one", { default: true }),
      model("bad id"),
      model("one"),
      model("two", { default: true }),
      model("three", {
        thinkingLevels: [{ id: "low", name: "Low" }],
        defaultThinkingLevel: "high",
      }),
      model("four", { description: "A model the agent describes" }),
    ];
    const listed = await models.list(adapter);
    expect(listed.map((kept) => kept.id)).toEqual(["one", "four"]);
    expect(logs).toEqual([
      'Dropped a model the agent test listed: it fails its schema at id: expected 1 to 100 printable ASCII characters other than a space, " and \\',
      "Dropped a model the agent test listed: its id is already listed",
      "Dropped a model the agent test listed: a default model is already listed",
      "Dropped a model the agent test listed: it fails its schema at defaultThinkingLevel: expected the id of one of the model's levels",
    ]);
    expect(logs.join("\n")).not.toContain("describes");
  });

  test("past the first 10 dropped models of a listing, only their count is logged", async () => {
    const { models, adapter, listing, logs } = setup();
    listing.models = [
      ...Array.from({ length: loggedModelDrops + 3 }, () => model("bad id")),
      model("good"),
    ];
    expect((await models.list(adapter)).map((kept) => kept.id)).toEqual(["good"]);
    expect(logs).toHaveLength(loggedModelDrops + 1);
    expect(logs.at(-1)).toBe(
      "Dropped 3 more models the agent test listed, past the first 10 it logged",
    );
  });

  test("a listing that is not a list fails", async () => {
    const { models, adapter, listing } = setup();
    listing.models = { models: [] } as unknown as ReportedModel[];
    expect(await refusal(models.list(adapter))).toMatchObject({ code: "agent_unavailable" });
  });

  test("the largest result fits in one frame", async () => {
    const { models, adapter, listing } = setup();
    const widest = (index: number) =>
      model(`${String(index).padStart(3, "0")}${"m".repeat(97)}`, {
        name: "🐋".repeat(200),
        description: "🐋".repeat(1000),
        thinkingLevels: Array.from({ length: 10 }, (_, level) => ({
          id: `${level}${"l".repeat(31)}`,
          name: "🐋".repeat(100),
        })),
        defaultThinkingLevel: `9${"l".repeat(31)}`,
      });
    listing.models = Array.from({ length: 100 }, (_, index) => widest(index));
    const listed = await models.list(adapter);
    expect(listed).toHaveLength(100);
    const frame = encodeMessage({
      type: "reply",
      id: Number.MAX_SAFE_INTEGER,
      result: { models: listed },
    });
    expect(frame.length).toBeLessThan(maxFrameLength);
  });
});

describe("checking a choice of model", () => {
  test("a model in the list, with one of its levels or none, passes", async () => {
    const { models, adapter } = setup();
    await models.checkChoice(adapter, "large", "high");
    await models.checkChoice(adapter, "large", null);
    await models.checkChoice(adapter, "small", null);
  });

  test("the agent's default passes without a listing", async () => {
    const { models, adapter, listings } = setup();
    await models.checkChoice(adapter, null, null);
    expect(listings).toHaveLength(0);
  });

  test("a model not in the list is unavailable", async () => {
    const { models, adapter } = setup();
    expect(await refusal(models.checkChoice(adapter, "huge", null))).toEqual({
      code: "model_unavailable",
      message: 'The agent "test" does not offer the model "huge"',
    });
  });

  test("a level the model does not offer is unavailable", async () => {
    const { models, adapter } = setup();
    expect(await refusal(models.checkChoice(adapter, "small", "high"))).toEqual({
      code: "model_unavailable",
      message: 'The model "small" does not offer the thinking level "high"',
    });
  });

  test("the alias of the default is checked as the default model, and passes when none is marked", async () => {
    const { models, adapter, listing } = setup();
    const aliased = { ...adapter, defaultModelAlias: "default" };
    listing.models = [
      model("large", { default: true, thinkingLevels: [{ id: "high", name: "High" }] }),
    ];
    await models.checkChoice(aliased, "default", "high");
    expect((await refusal(models.checkChoice(aliased, "default", "low"))).code).toBe(
      "model_unavailable",
    );
    expect((await refusal(models.checkChoice(adapter, "default", null))).code).toBe(
      "model_unavailable",
    );
    listing.models = [model("large")];
    models.forget(adapter.id);
    await models.checkChoice(aliased, "default", "high");
  });
});

describe("models added by id", () => {
  test("only the agents whose added models differ have other models", () => {
    expect([
      ...agentsWithOtherModels(
        { a: { added: [{ id: "one" }] }, b: { added: [{ id: "one" }] }, c: { off: true } },
        { a: { added: [{ id: "one" }], off: true }, d: { added: [{ id: "two" }] } },
      ),
    ]).toEqual(["b", "d"]);
  });

  test("follow the listed models, marked added and named by their id when unnamed", async () => {
    const { models, adapter } = setup({}, [{ id: "fresh", name: "Fresh" }, { id: "plain" }]);
    const listed = await models.list(adapter);
    expect(listed.slice(-2)).toEqual([
      expect.objectContaining({ id: "fresh", name: "Fresh", added: true, default: false }),
      expect.objectContaining({ id: "plain", name: "plain", added: true }),
    ]);
  });

  test("can start a session, though not with a thinking level", async () => {
    const { models, adapter } = setup({}, [{ id: "fresh" }]);
    await models.checkChoice(adapter, "fresh", null);
    expect((await refusal(models.checkChoice(adapter, "fresh", "high"))).code).toBe(
      "model_unavailable",
    );
  });

  test("an id the agent already lists keeps the agent's entry", () => {
    const listed: AgentModel[] = [{ ...model("small"), default: false } as AgentModel];
    expect(withAddedModels(listed, [{ id: "small", name: "Mine" }])).toEqual(listed);
  });

  test("take the provider shared by listed ids with the same prefix", () => {
    const listed = [
      model("cloud/one", { provider: "Cloud" }),
      model("cloud/two", { provider: "Cloud" }),
      model("mixed/one", { provider: "A" }),
      model("mixed/two", { provider: "B" }),
    ] as AgentModel[];
    const merged = withAddedModels(listed, [
      { id: "cloud/new" },
      { id: "mixed/new" },
      { id: "bare" },
    ]);
    expect(merged.slice(4).map((added) => added.provider)).toEqual(["Cloud", undefined, undefined]);
  });

  test("stop at the most models a listing can hold", () => {
    const listed = Array.from(
      { length: maxModels },
      (_, index) => model(`m${index}`) as AgentModel,
    );
    expect(withAddedModels(listed, [{ id: "extra" }])).toHaveLength(maxModels);
  });
});
