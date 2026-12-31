const prefix = "terminal.folder.";

export const isFolderCommand = (id: string) => id.startsWith(prefix);

/** A desktop machine id (up to 12), a name (up to 32) and a slot such as /2 fit in 64.
 * The final dot keeps a name ending in /2 distinct from the second shortcut. */
export function folderCommandId(machine: string, name: string) {
  return prefix + machine + "." + name.trim() + ".";
}
