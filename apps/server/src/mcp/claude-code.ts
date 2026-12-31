import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { parseConfiguration, type OwnMcpServers } from "./configuration.ts";

const maxBytes = 4 * 1024 * 1024;

export async function ownMcpServers(
  home: string,
  platform?: NodeJS.Platform,
): Promise<OwnMcpServers> {
  const file = ".claude.json";
  try {
    const handle = await open(
      join(home, file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOATIME,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maxBytes)
        return { file, reason: "Expected a regular file of at most 4 MiB." };
      const bytes = Buffer.alloc(stat.size);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      const after = await handle.stat();
      if (length !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
        return { file, reason: "The file changed while it was read." };
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { file, servers: parseConfiguration(text, platform) };
    } finally {
      await handle.close();
    }
  } catch {
    return { file, reason: "Cannot read the MCP configuration or its entries." };
  }
}
