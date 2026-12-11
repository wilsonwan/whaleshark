import type { MessageType } from "./messages.ts";
import type { EventName, MethodName } from "./methods.ts";

const epoch = "q8Jm3vX2bN5tR7wY9zA1cQ";
const machine = (seq: number, name: string) => ({
  kind: "machine",
  id: "5f0c2a8e-7d41-4b6a-9e3c-1a2b3c4d5e6f",
  seq,
  data: { name },
});
const apiId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const webId = "c7d4e2f1-0a9b-4c8d-b6e5-f4a3b2c1d0e9";
const project = (seq: number, id: string, name: string, path: string) => ({
  kind: "project",
  id,
  seq,
  data: { name, path },
});

/** Example params and results of `directory.subscribe`. */
const directorySubscribe = {
  params: [
    {},
    { cursor: { epoch, seq: 0 } },
    { cursor: { epoch, seq: 3 } },
    { cursor: { epoch: "an epoch from before a restart", seq: 9007199254740991 } },
  ],
  result: [
    // A reset: the client had no cursor, or one from another epoch or ahead of the server.
    { epoch, seq: 1, reset: true, entities: [machine(1, "workstation")] },
    // A reset after a start: the machine, then every stored project.
    {
      epoch,
      seq: 3,
      reset: true,
      entities: [
        machine(1, "workstation"),
        project(2, apiId, "api", "/home/ada/code/api"),
        project(3, webId, "Payments", "/srv/build/web"),
      ],
    },
    // A catch-up: the machine was renamed after the client's cursor.
    { epoch, seq: 4, reset: false, entities: [machine(4, "workstation.lan")] },
    // A catch-up from the current cursor: nothing changed.
    { epoch, seq: 4, reset: false, entities: [] },
  ],
};

/** Example data of `directory.changed`. */
const directoryChanged = [
  { epoch, previous: 3, seq: 4, entities: [machine(4, "workstation.lan")] },
  // A project was added.
  { epoch, previous: 4, seq: 5, entities: [project(5, apiId, "api", "/home/ada/code/api")] },
  // A project was renamed: the change carries the whole entity.
  { epoch, previous: 5, seq: 6, entities: [project(6, apiId, "API server", "/home/ada/code/api")] },
];

/** Example params and results of `folders.list`. */
const foldersList = {
  params: [
    // The home folder, without hidden folders.
    {},
    { path: "~" },
    { path: "~/code", hidden: false },
    { path: "/home/ada/code/../code/", hidden: true },
    { path: "/" },
  ],
  result: [
    {
      path: "/home/ada/code",
      parent: "/home/ada",
      home: "/home/ada",
      entries: [
        // A Git repository that is a project.
        { name: "api", git: true, link: false, readable: true, project: apiId },
        // A symbolic link to a folder.
        { name: "current", git: false, link: true, readable: true },
        // A folder the user cannot list.
        { name: "locked", git: false, link: false, readable: false },
        { name: "Notes", git: false, link: false, readable: true },
      ],
      truncated: false,
    },
    // A listing of a project's own folder, with hidden folders.
    {
      path: "/home/ada/code/api",
      parent: "/home/ada/code",
      home: "/home/ada",
      project: apiId,
      entries: [
        { name: ".git", git: false, link: false, readable: true },
        { name: "src", git: false, link: false, readable: true },
      ],
      truncated: false,
    },
    // The root folder has no parent.
    {
      path: "/",
      parent: null,
      home: "/home/ada",
      entries: [
        { name: "home", git: false, link: false, readable: true },
        { name: "srv", git: false, link: false, readable: true },
      ],
      truncated: false,
    },
    // A folder with more folders than one listing returns: the first ones by name.
    {
      path: "/srv/cache",
      parent: "/srv",
      home: "/home/ada",
      entries: [
        { name: "0000", git: false, link: false, readable: true },
        { name: "0001", git: false, link: false, readable: true },
      ],
      truncated: true,
    },
    // A folder of files only, with more entries than the server reads.
    { path: "/srv/logs", parent: "/srv", home: "/home/ada", entries: [], truncated: true },
  ],
};

/** Example params and results of `projects.add`. */
const projectsAdd = {
  params: [{ path: "~/code/api" }, { path: "/srv/build/web" }, { path: "~" }, { path: "/" }],
  result: [
    { project: { id: apiId, name: "api", path: "/home/ada/code/api" } },
    // The root folder's name is `/`.
    { project: { id: webId, name: "/", path: "/" } },
  ],
};

/** Example params and results of `projects.rename`. */
const projectsRename = {
  params: [
    { id: apiId, name: "API server" },
    { id: webId, name: "Payments" },
  ],
  result: [{ project: { id: apiId, name: "API server", path: "/home/ada/code/api" } }],
};

/** A reply with an error, for the examples. */
const refusal = (id: number, code: string, message: string) => ({
  type: "reply",
  id,
  error: { code, message },
});

/** Example refusals of `folders.list`, `projects.add` and `projects.rename`. */
const projectRefusals = [
  refusal(
    300,
    "invalid_params",
    "Invalid params for folders.list at params.path: expected an absolute path, ~, or a path that starts with ~/",
  ),
  refusal(301, "not_found", "The folder /home/ada/code/gone does not exist"),
  refusal(302, "not_a_folder", "/home/ada/code/notes.txt is not a folder"),
  refusal(303, "permission_denied", "You cannot list the folder /home/ada/code/locked"),
  refusal(304, "not_allowed", "The real path of /home/ada/code/odd is not valid UTF-8"),
  refusal(
    311,
    "not_allowed",
    "The real path of /home/ada/code/tab\there holds a control character, so it cannot be a project",
  ),
  refusal(312, "timed_out", "Checking /mnt/remote/api took more than 10 seconds"),
  refusal(
    305,
    "not_allowed",
    "/home/ada/.whaleshark is the server's data folder, or inside it, so it cannot be a project",
  ),
  refusal(306, "timed_out", "Listing /mnt/remote took more than 10 seconds"),
  refusal(307, "already_added", "/home/ada/code/api is already the project api"),
  refusal(
    308,
    "too_many_projects",
    "The server already holds 1000 projects, its most, so /home/ada/code/web cannot be added",
  ),
  refusal(
    309,
    "invalid_params",
    "Invalid params for projects.rename at params.name: expected 1 to 100 characters, with no control character, once trimmed",
  ),
  refusal(310, "not_found", "No project has the id 3b9e1f4a-0000-4000-8000-000000000000"),
];

function requests(method: MethodName, firstId: number, params: readonly unknown[]) {
  return params.map((value, index) => ({
    type: "request",
    id: firstId + index,
    method,
    params: value,
  }));
}

function replies(firstId: number, results: readonly unknown[]) {
  return results.map((result, index) => ({ type: "reply", id: firstId + index, result }));
}

/**
 * Example messages, as the JSON a peer sends. The tests parse each one against its schema, and the
 * Kotlin parser's fixtures are generated from them. Each example is valid. Keep at least one per
 * message type and per method, and add examples when a schema grows.
 */
export const messageExamples: Record<MessageType, readonly unknown[]> = {
  hello: [
    {
      type: "hello",
      protocol: 1,
      features: [],
      app: { name: "whaleshark-server", version: "0.0.0" },
    },
    {
      type: "hello",
      protocol: 1,
      features: ["terminal.frames", "files.transfer"],
      app: { name: "whaleshark-desktop", version: "0.0.1-dev+b4e2c1" },
    },
  ],
  request: [
    { type: "request", id: 0, method: "ping", params: {} },
    { type: "request", id: 9007199254740991, method: "ping" },
    ...directorySubscribe.params.map((params, index) => ({
      type: "request",
      id: 100 + index,
      method: "directory.subscribe",
      params,
    })),
    ...requests("folders.list", 200, foldersList.params),
    ...requests("projects.add", 220, projectsAdd.params),
    ...requests("projects.rename", 240, projectsRename.params),
  ],
  reply: [
    { type: "reply", id: 0, result: {} },
    ...directorySubscribe.result.map((result, index) => ({
      type: "reply",
      id: 100 + index,
      result,
    })),
    ...replies(200, foldersList.result),
    ...replies(220, projectsAdd.result),
    ...replies(240, projectsRename.result),
    ...projectRefusals,
    {
      type: "reply",
      id: 42,
      error: { code: "unknown_method", message: "The server has no method called directory.list" },
    },
    {
      type: "reply",
      id: 43,
      error: {
        code: "invalid_params",
        message: "Invalid params for ping at params: expected an object",
      },
    },
    {
      type: "reply",
      id: 44,
      error: { code: "internal", message: "The method failed in the server" },
    },
    {
      type: "reply",
      id: 45,
      error: {
        code: "too_large",
        message: "The reply to directory.subscribe does not fit in one frame",
      },
    },
  ],
  event: directoryChanged.map((data) => ({ type: "event", name: "directory.changed", data })),
  bye: [
    {
      type: "bye",
      reason: "incompatible",
      message: "The server speaks protocol 1, and this client speaks protocol 2",
    },
    {
      type: "bye",
      reason: "protocol_error",
      message: "A frame of 70000 bytes is over the limit of 65536 bytes",
    },
    { type: "bye", reason: "hello_timeout", message: "No hello arrived within 30 seconds" },
    { type: "bye", reason: "busy", message: "The server already has 256 connections" },
    { type: "bye", reason: "stopping", message: "The server is stopping" },
  ],
};

/** Example params and results of each method in the method table. */
export const methodExamples: Record<
  MethodName,
  { params: readonly unknown[]; result: readonly unknown[] }
> = {
  ping: { params: [{}], result: [{}] },
  "directory.subscribe": directorySubscribe,
  "folders.list": foldersList,
  "projects.add": projectsAdd,
  "projects.rename": projectsRename,
};

/** Example data of each event in the event table. */
export const eventExamples: Record<EventName, readonly unknown[]> = {
  "directory.changed": directoryChanged,
};
