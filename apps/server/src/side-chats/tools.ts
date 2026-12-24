import { maxPathLength } from "@whaleshark/protocol";
import { z } from "zod";
import { MethodError } from "../method-error.ts";
import { Catalogue, defineTool, textInput, type ToolCall } from "../tools/catalogue.ts";
import { maxQueryLengths, type Reading } from "./reading.ts";

const maxResultBytes = 32 * 1024;
const pathInput = (min: 0 | 1 = 1) => textInput(maxPathLength, min);
const inFolder = "The path is relative to the session's folder; nothing outside it can be read.";

/**
 * The only tools of a side chat. `sessionOf` gives the session a side chat belongs to, whose
 * folder is read.
 */
export function sideChatTools(reading: () => Reading, sessionOf: (chat: string) => string) {
  const tool = <Input>(
    name: string,
    title: string,
    description: string,
    input: z.ZodType<Input>,
    run: (reading: Reading, session: string, input: Input, signal: AbortSignal) => Promise<string>,
  ) =>
    defineTool({
      name,
      title,
      description,
      input,
      area: "reading",
      core: true,
      askFirst: false,
      needsTurn: false,
      run: async ({ session, input, signal }: ToolCall<Input>) => {
        try {
          return { text: await run(reading(), sessionOf(session), input, signal) };
        } catch (error) {
          if (error instanceof MethodError) return { error: error.message };
          throw error;
        }
      },
    });
  return new Catalogue(
    [
      tool(
        "read_file",
        "Read a file",
        `Reads a text file of the session's folder, from start_line on, about 28 KiB at a time. ${inFolder}`,
        z.object({
          path: pathInput(),
          start_line: z.number().int().min(1).max(100_000_000).optional(),
        }),
        (reading, session, input) => reading.read(session, input.path, input.start_line ?? 1),
      ),
      tool(
        "search_files",
        "Search in files",
        `Finds a text in the files of the session's folder, ignoring case, and gives each line with its file and number. Set regex for an extended regular expression, and folder to search in one folder only. ${inFolder}`,
        z.object({
          query: textInput(maxQueryLengths.search),
          regex: z.boolean().optional(),
          folder: pathInput(0).optional(),
        }),
        (reading, session, input, signal) =>
          reading.search(session, input.query, input.regex ?? false, input.folder ?? "", signal),
      ),
      tool(
        "find_files",
        "Find files",
        "Finds files of the session's folder by a part of their name or path, best match first.",
        z.object({ query: textInput(maxQueryLengths.find) }),
        (reading, session, input) => reading.find(session, input.query),
      ),
      tool(
        "list_folder",
        "List a folder",
        `Lists the entries of a folder, or of the session's folder without a path. ${inFolder}`,
        z.object({ path: pathInput(0).optional() }),
        (reading, session, input) => reading.list(session, input.path ?? ""),
      ),
      tool(
        "show_changes",
        "Show changes",
        `Without a path, lists the files with uncommitted changes and those changed since the branch began. With the path of a file, shows its changed lines. ${inFolder}`,
        z.object({ path: pathInput(0).optional() }),
        (reading, session, input) => reading.changes(session, input.path ?? ""),
      ),
    ],
    maxResultBytes,
  );
}
