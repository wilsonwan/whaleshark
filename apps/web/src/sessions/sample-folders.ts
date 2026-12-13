import { file, folder, link, repo, type FolderTree, type TreeEntry } from "./mock-folders";

/*
  The sample set's folder tree, which the folder browser lists in a plain browser. The home
  folder holds the sample projects' folders. The tree also holds folders that are Git
  repositories and folders that are not, hidden folders, links, a folder the user cannot list, a
  folder with more folders than one listing shows, and folders nested several levels down.
*/

/** The sample tree's home folder. */
export const sampleHome = "/home/dev";

/** How many folders the scratch folder holds: more than one listing shows. */
export const scratchFolders = 2500;

function scratch(): Record<string, TreeEntry> {
  const entries: Record<string, TreeEntry> = {};
  for (let index = 1; index <= scratchFolders; index++) {
    entries[`run-${String(index).padStart(4, "0")}`] = folder();
  }
  return entries;
}

export function sampleFolderTree(machine?: string): FolderTree {
  return {
    home: sampleHome,
    root: folder({
      home: folder({
        dev: folder({
          ".cache": folder({ pnpm: folder() }),
          ".config": folder({ whaleshark: folder(), git: folder() }),
          code: folder({
            whaleshark: repo({
              apps: folder({
                web: folder({ src: folder({ sessions: folder(), settings: folder() }) }),
                desktop: folder({ src: folder() }),
                server: folder({ src: folder() }),
              }),
              packages: folder({ protocol: folder({ src: folder() }) }),
              "README.md": file(),
            }),
            "api-gateway": repo({ src: folder({ routes: folder() }) }),
            "docs-site": repo({ content: folder({ guides: folder({ setup: folder() }) }) }),
            "payments-api": repo({ src: folder() }),
            "infra-terraform": repo({ modules: folder({ network: folder() }) }),
            notes: folder({ drafts: folder() }),
            current: link("whaleshark"),
            "README.md": file(),
          }),
          work: link("/home/dev/code"),
          private: folder({ keys: folder() }, true),
          scratch: folder(scratch()),
          Documents: folder({ invoices: folder() }),
          Downloads: folder(),
          ...(machine && { [machine]: folder() }),
          gone: link("/home/dev/removed"),
          "notes.txt": file(),
        }),
      }),
      root: folder({}, true),
      srv: folder({ mirrors: folder({ "linux.git": folder() }) }),
      tmp: folder(),
      usr: folder({ local: folder({ src: folder() }) }),
    }),
  };
}
