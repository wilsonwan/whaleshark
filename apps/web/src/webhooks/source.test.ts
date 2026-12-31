import { expect, test } from "vite-plus/test";
import { methodExamples, webhookMethods } from "@whaleshark/protocol";
import { fakeServer, result } from "../test/server";
import { serverWebhooks } from "./source";

test("the page sends each webhook request with its own parameters", async () => {
  const fake = fakeServer();
  const store = serverWebhooks((method, params) => fake.server.request(method, params));
  const make = webhookMethods["webhooks.create"].params.parse(
    methodExamples["webhooks.create"].params[0],
  );
  const { id, updatedAt } = webhookMethods["webhooks.create"].result.parse(
    methodExamples["webhooks.create"].result[0],
  ).webhook;
  const set = { on: true, to: "anyone", name: "whaleshark.example.ts.net" } as const;
  const update = { id, ifUpdatedAt: updatedAt, enabled: false };
  const delivery = "a".repeat(22);
  const answers = [
    store.status(),
    store.set(set),
    store.list(),
    store.create(make),
    store.update(update),
    store.newSecret(id),
    store.deliveries(id),
    store.delivery(id, delivery),
    store.preview({ id, event: null, body: "{}" }),
    store.again(id, delivery),
    store.remove(id),
  ];
  expect(fake.requests.map(({ method, params }) => [method, params])).toEqual([
    ["webhooks.status", {}],
    ["webhooks.set", set],
    ["webhooks.list", {}],
    ["webhooks.create", make],
    ["webhooks.update", update],
    ["webhooks.newSecret", { id }],
    ["webhooks.deliveries", { id }],
    ["webhooks.delivery", { id, delivery }],
    ["webhooks.preview", { id, event: null, body: "{}" }],
    ["webhooks.again", { id, delivery }],
    ["webhooks.delete", { id }],
  ]);
  const replies = fake.requests.map(({ method }) => methodExamples[method].result[0]);
  for (const reply of replies) fake.reply(result(reply as object));
  expect(await Promise.all(answers)).toEqual(replies);
});

test("a failed change reports the server message and a lost reply asks the person to check first", async () => {
  const fake = fakeServer();
  const store = serverWebhooks((method, params) => fake.server.request(method, params));
  const failure = store.set({ on: true, to: "here" });
  fake.reply({ outcome: "error", code: "conflict", message: "The public name changed." });
  await expect(failure).rejects.toThrow("The public name changed.");
  const lost = store.newSecret("a".repeat(22));
  fake.reply({ outcome: "failure", reason: "connection_lost" });
  await expect(lost).rejects.toThrow("Check the list");
  expect(fake.waiting()).toEqual([]);
});

test("the menu and page share pending reads until a revision or reconnect", async () => {
  const fake = fakeServer();
  let connection = 1;
  const store = serverWebhooks(
    (method, params) => fake.server.request(method, params),
    () => connection,
  );
  const first = store.list();
  expect(store.list()).toBe(first);
  store.refresh();
  const changed = store.list();
  expect(changed).not.toBe(first);
  connection++;
  const current = store.list();
  expect(current).not.toBe(changed);
  for (const read of [first, changed, current]) {
    fake.reply(result({ webhooks: [] }));
    await read;
  }
  expect(fake.waiting()).toEqual([]);
});
