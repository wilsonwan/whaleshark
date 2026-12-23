/** The folder inside `system` that a path such as `\\wsl.localhost\Ubuntu\home\me` names. */
export function ownFolder(path: string, system: string): string | undefined {
  const match = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)?$/i.exec(path);
  if (match?.[1]?.toLowerCase() !== system.toLowerCase()) return;
  return (match[2] ?? "").replaceAll("\\", "/").replace(/\/+$/, "") || "/";
}

export const isNetworkFolder = (path: string) => path.startsWith("\\\\");

const mark = "WHALESHARK-FOLDER ";
export function readFolder(output: string): string | undefined {
  const line = output.split("\n").find((text) => text.startsWith(mark));
  return line?.slice(mark.length) || undefined;
}
