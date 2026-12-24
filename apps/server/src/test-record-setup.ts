import { basename } from "node:path";
import { beforeEach } from "vite-plus/test";

beforeEach(({ task, onTestFailed }) => {
  const from = Date.now();
  onTestFailed(async () => {
    const { explainServers } = await import("./test-record.ts");
    const error = task.result?.errors?.at(-1);
    const text = await explainServers({ name: `${basename(task.file.name)} ${task.name}`, from });
    if (error && text) error.message += `\n\n${text}`;
  });
});
