import type { ForgeRepository } from "./forge.ts";

export function repositoryKey({ host, owner, name }: ForgeRepository) {
  return JSON.stringify([host, owner.toLowerCase(), name.toLowerCase()]);
}
