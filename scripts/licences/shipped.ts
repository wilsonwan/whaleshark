import { join, resolve } from "node:path";
import { build, normalizePath, type Plugin } from "vite-plus";
import { buildLib } from "../server-bundle.ts";

/** What a build put in its output. */
export interface Shipped {
  /** The modules and assets, by absolute path with `/` between folders. */
  files: readonly string[];
  /** The style sheets, joined. */
  styles: string;
}

export const scanName = "licence-scan";

function scan(root: string, files: Set<string>, styles: string[]): Plugin {
  return {
    name: scanName,
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk") for (const id of output.moduleIds) files.add(id);
        else {
          for (const file of output.originalFileNames)
            files.add(normalizePath(resolve(root, file)));
          if (output.fileName.endsWith(".css")) styles.push(String(output.source));
        }
      }
    },
  };
}

async function scanApp(checkout: string, app: string, modes: readonly string[]): Promise<Shipped> {
  const root = join(checkout, "apps", app);
  const files = new Set<string>();
  const styles: string[] = [];
  for (const mode of modes)
    await build({
      root,
      mode,
      logLevel: "warn",
      plugins: [scan(root, files, styles)],
      build: { write: false },
    });
  return { files: [...files], styles: styles.join("\n") };
}

/** Builds the web app and the desktop programs that are packaged, and writes nothing. */
export async function desktopShipped(checkout: string): Promise<Shipped> {
  const web = await scanApp(checkout, "web", ["production"]);
  const desktop = await scanApp(checkout, "desktop", ["main", "preload", "askpass"]);
  return { files: [...web.files, ...desktop.files], styles: web.styles };
}

/** Builds the server's `lib`, and writes nothing. */
export function serverFiles(checkout: string): Promise<readonly string[]> {
  return buildLib(checkout, undefined, "x64");
}
