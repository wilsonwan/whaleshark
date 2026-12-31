// Git's rules for a ref's full name, as `git check-ref-format` gives them.
const forbiddenInRef = /[ ~^:?*[\\]/;

function hasAsciiControl(name: string): boolean {
  for (let index = 0; index < name.length; index++) {
    const code = name.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isRefName(name: string): boolean {
  if (forbiddenInRef.test(name) || hasAsciiControl(name)) return false;
  if (name.includes("..") || name.includes("@{")) return false;
  if (name === "@" || name.endsWith(".")) return false;
  return name
    .split("/")
    .every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** A name `git check-ref-format --branch` and `git branch` take as a new branch's. */
export function isBranchName(name: string): boolean {
  return !name.startsWith("-") && name !== "HEAD" && isRefName(`refs/heads/${name}`);
}
