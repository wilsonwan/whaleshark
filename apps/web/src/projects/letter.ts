export function projectLetter(name: string): string {
  const first = /[\p{L}\p{N}]/u.exec(name)?.[0] ?? Array.from(name)[0] ?? "";
  return Array.from(first.toUpperCase())[0] ?? "";
}
