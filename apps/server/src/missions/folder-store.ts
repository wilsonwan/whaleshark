import type { DatabaseSync } from "node:sqlite";
import { missionFolderAskSchema, missionLimits } from "@whaleshark/protocol";
import { z } from "zod";
import { isLocalAbsolutePath, nativePlatform } from "../host-paths.ts";

const wantedSchema = missionFolderAskSchema.extend({
  /** The first message of a new thread, or the one that a thread gets with its folder. */
  text: z
    .string()
    .regex(/\S/u)
    .refine((text) => Array.from(text).length <= missionLimits.detail),
});

/** What the coordinator wants with an ask for a folder. */
export type WantedFolder = z.output<typeof wantedSchema>;

function readWanted(text: string, platform: NodeJS.Platform): WantedFolder | undefined {
  try {
    const wanted = wantedSchema.safeParse(JSON.parse(text)).data;
    return wanted?.places.every(({ path }) => isLocalAbsolutePath(path, platform))
      ? wanted
      : undefined;
  } catch {
    return undefined;
  }
}

export interface ThreadFolder {
  /** The id of the folder among those that Whaleshark knows. */
  project: string;
  /** Whether the thread was started in it. */
  isHome: boolean;
}

/** What the asks for a folder need beyond their rows, and the folders that one thread may use. */
export class FolderStore {
  readonly #db: DatabaseSync;
  readonly #platform: NodeJS.Platform;

  constructor(db: DatabaseSync, platform: NodeJS.Platform = nativePlatform) {
    this.#platform = platform;
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS mission_folder_asks (
      mission TEXT NOT NULL,
      ask TEXT NOT NULL,
      wanted TEXT NOT NULL,
      PRIMARY KEY (mission, ask),
      FOREIGN KEY (mission, ask) REFERENCES mission_asks (mission, id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mission_thread_folders (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      part TEXT NOT NULL,
      project TEXT NOT NULL,
      home INTEGER NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (mission, part, project)
    ) STRICT;`);
  }

  /** Those that can be read, by the id of the ask. */
  wanted(mission: string): Map<string, WantedFolder> {
    const rows = this.#db
      .prepare("SELECT ask, wanted FROM mission_folder_asks WHERE mission=?")
      .all(mission);
    return new Map(
      rows.flatMap((row) => {
        const wanted = readWanted(String(row.wanted), this.#platform);
        return wanted ? [[String(row.ask), wanted] as const] : [];
      }),
    );
  }

  want(mission: string, ask: string, wanted: WantedFolder): void {
    this.#db
      .prepare("INSERT INTO mission_folder_asks (mission,ask,wanted) VALUES (?,?,?)")
      .run(mission, ask, JSON.stringify(wanted));
  }

  /** The one given first comes first. */
  ofThread(mission: string, part: string): ThreadFolder[] {
    return this.#db
      .prepare(
        "SELECT project, home FROM mission_thread_folders WHERE mission=? AND part=? ORDER BY at, rowid",
      )
      .all(mission, part)
      .map((row) => ({ project: String(row.project), isHome: !!row.home }));
  }

  give(mission: string, part: string, { project, isHome }: ThreadFolder, now: number): void {
    this.#db
      .prepare(
        `INSERT INTO mission_thread_folders (mission,part,project,home,at) VALUES (?,?,?,?,?)
        ON CONFLICT(mission,part,project) DO NOTHING`,
      )
      .run(mission, part, project, Number(isHome), now);
  }

  /** A thread that only left the plan keeps its folders. */
  forget(mission: string, part: string): void {
    this.#db
      .prepare("DELETE FROM mission_thread_folders WHERE mission=? AND part=?")
      .run(mission, part);
  }
}
