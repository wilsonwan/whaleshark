import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { databaseFileName, isDamageError } from "../database.ts";
import { Conversations } from "./conversations.ts";
import { removeIndex, SearchIndex, searchFileName } from "./index-file.ts";
import type { SearchReply, SearchRequest } from "./search.ts";
import { Searcher } from "./searcher.ts";

const lookAgainMs = 30_000;
const shortestPauseMs = 20;
/** Reading old conversations takes at most a fifth of one processor. */
const pausePerWork = 4;

const { dataDir } = workerData as { dataDir: string };
const indexPath = join(dataDir, searchFileName);
const port = parentPort!;

let wake = () => {};
const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });

const conversations = new Conversations(join(dataDir, databaseFileName));
const index = SearchIndex.open(indexPath);
const searcher = new Searcher(conversations, index);

/** The index can be made anew, so a damaged one is removed before this thread ends. */
function removeDamaged<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (isDamageError(error)) removeIndex(indexPath);
    throw error;
  }
}

let again = false;
port.on("message", (request: SearchRequest) => {
  if (request.op === "refresh") {
    again = true;
    wake();
    return;
  }
  const reply: SearchReply = {
    id: request.id,
    found: removeDamaged(() => searcher.find(request.query, request.project, request.mission)),
  };
  port.postMessage(reply);
});

for (;;) {
  const version = conversations.version();
  const steps = searcher.fill();
  for (;;) {
    const began = performance.now();
    if (removeDamaged(() => steps.next().done)) break;
    await pause(Math.max(shortestPauseMs, (performance.now() - began) * pausePerWork));
  }
  while (!again && conversations.version() === version) await pause(lookAgainMs);
  again = false;
}
