import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Licence, LicenceList } from "../../apps/web/src/licences/list.ts";
import { finishEntries } from "./entries.ts";
import { grammarNotices } from "./grammars.ts";
import { checkNoticesUsed, packageEntry, packageFolders } from "./npm.ts";
import { nodeEntry, ownLicence, serverEntries } from "./server.ts";
import { desktopShipped, serverFiles, type Shipped } from "./shipped.ts";

const places = ["Desktop"] as const;

const reviewedGrammars = { langs: "4.8.2", range: "^1.34.0", notices: "1.34.3" };

/** Shiki's grammars that tm-grammars, where they come from, names no licence for. */
const unlicensedGrammars = [
  "abap",
  "applescript",
  "dax",
  "dream-maker",
  "erb",
  "glsl",
  "hurl",
  "kusto",
  "logo",
  "matlab",
  "mipsasm",
  "po",
  "rel",
  "sparql",
  "tcl",
  "toml",
  "ts-tags",
  "tsx-tags",
  "turtle",
  "yaml",
];

const isAlias = (file: string) => /^\s*export \{ default \} from/m.test(readFileSync(file, "utf8"));

/** The entry of the grammars inside `@shikijs/langs`, each under the licence of its own project. */
export function grammarsEntry(checkout: string, files: readonly string[]): Licence {
  const modules = files.filter((file) => /\/@shikijs\/langs\/dist\/[^/]+\.mjs$/.test(file));
  const [first] = modules;
  if (first === undefined) throw new Error("No grammar ships, so their licence entry matches none");
  const manifest = join(checkout, "apps/web/node_modules/tm-grammars/package.json");
  const { version } = JSON.parse(readFileSync(manifest, "utf8")) as { version: string };
  const { version: langs, devDependencies } = JSON.parse(
    readFileSync(join(dirname(first), "../package.json"), "utf8"),
  ) as { version: string; devDependencies: Record<string, string> };
  const range = devDependencies["tm-grammars"];
  if (
    langs !== reviewedGrammars.langs ||
    range !== reviewedGrammars.range ||
    version !== reviewedGrammars.notices
  )
    throw new Error(
      `Review the notices of tm-grammars ${version} for @shikijs/langs ${langs}, which asks for tm-grammars ${range}`,
    );
  const names = modules
    .filter((file) => !isAlias(file))
    .map((file) => file.replace(/^.*\/|\.mjs$/g, ""));
  const notice = readFileSync(join(dirname(manifest), "NOTICE"), "utf8");
  const { text, missing } = grammarNotices(notice, names);
  if (missing.join() !== unlicensedGrammars.join())
    throw new Error(`tm-grammars names no licence for these grammars: ${missing.join(", ")}`);
  return {
    name: "tm-grammars",
    version,
    licence: "Various",
    places,
    source: "https://github.com/shikijs/textmate-grammars-themes",
    covers: ["The grammars from @shikijs/langs that Whaleshark uses"],
    note: `Each grammar has the licence of its own project. tm-grammars names none for ${missing.join(", ")}.`,
    text,
  };
}

function electronEntry(checkout: string): Licence {
  const folder = dirname(
    createRequire(join(checkout, "apps/desktop/package.json")).resolve("electron/package.json"),
  );
  return {
    ...packageEntry(folder, places),
    name: "Electron",
    note: "The licences of Chromium and the other parts of Electron are in LICENSES.chromium.html, in the folder the app runs from.",
  };
}

export function desktopEntries(checkout: string, { files, styles }: Shipped): Licence[] {
  if (!styles.includes("--tw-"))
    throw new Error("The style sheet holds nothing of Tailwind CSS, so its entry matches nothing");
  return finishEntries([
    ...packageFolders(files).map((folder) => packageEntry(folder, places)),
    packageEntry(join(checkout, "apps/web/node_modules/tailwindcss"), places),
    grammarsEntry(checkout, files),
    electronEntry(checkout),
    { ...nodeEntry(), places },
  ]);
}

/** The whole list of the desktop app's page. It builds every program to see what is in it. */
export async function desktopList(checkout: string): Promise<LicenceList> {
  const desktop = desktopEntries(checkout, await desktopShipped(checkout));
  const server = serverEntries(checkout, await serverFiles(checkout), ["x64", "arm64"]);
  const entries = finishEntries([...desktop, ...server]);
  checkNoticesUsed(entries);
  return { own: ownLicence(checkout), entries };
}
