/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { touched, watchChanges } from "./speed-app-page.ts";

const message = (seq: number) => `<div data-seq="${seq}"><p>Message ${seq}</p></div>`;
const messages = (...seqs: number[]) => `<div data-rows="">${seqs.map(message).join("")}</div>`;
const row = (title: string) =>
  `<li><button><span><span>${title}</span><span>1 min</span></span></button></li>`;
const rows = (...titles: string[]) =>
  `<section><h3>Needs you</h3><ul>${titles.map(row).join("")}</ul></section>`;
const thread = (id: string) =>
  `<li><button data-thread="${id}"><span><span></span></span><span>Water it</span></button></li>`;

let chat: Element;
let overview: Element;

beforeEach(() => {
  document.body.innerHTML = `
    <div aria-label="Conversation">${messages(1, 2)}${messages(3)}</div>
    <aside aria-label="Overview">${rows("Paint the fence", "Oil the gate")}</aside>`;
  [chat, overview] = document.body.children as unknown as [Element, Element];
  watchChanges();
});

afterEach(() => {
  document.body.replaceChildren();
});

async function counted() {
  await Promise.resolve();
  return touched();
}

test("counts a message and a row whose text changes, once each", async () => {
  for (const text of ["2 min", "3 min"]) {
    chat.querySelector("[data-seq] p")!.firstChild!.nodeValue = text;
    overview.querySelector("li span span:last-child")!.textContent = text;
  }
  expect(await counted()).toEqual({ messages: 1, rows: 1 });
});

test("counts each message of a group that is new", async () => {
  chat.insertAdjacentHTML("beforeend", messages(4, 5));
  expect(await counted()).toEqual({ messages: 2, rows: 0 });
});

test("counts each message of a group that a copy replaces", async () => {
  const group = chat.firstElementChild!;
  group.replaceWith(group.cloneNode(true));
  expect(await counted()).toEqual({ messages: 2, rows: 0 });
});

test("counts each row of an overview that is drawn anew", async () => {
  overview.innerHTML = rows("Paint the fence", "Oil the gate");
  expect(await counted()).toEqual({ messages: 0, rows: 2 });
});

test("counts each thread by itself, also when two have the same words", async () => {
  overview.insertAdjacentHTML("beforeend", `<ul>${thread("a")}${thread("b")}</ul>`);
  expect(await counted()).toEqual({ messages: 0, rows: 2 });
});

test("counts no message or row for what is drawn anew outside the chat and the overview", async () => {
  document.body.insertAdjacentHTML("beforeend", `${messages(6)}<ul>${row("Elsewhere")}</ul>`);
  expect(await counted()).toEqual({ messages: 0, rows: 0 });
});
