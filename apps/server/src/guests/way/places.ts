import { existsSync } from "node:fs";
import { join } from "node:path";

export interface WayPlaces {
  /** Where the program lies. */
  programs: string;
  /** The program's own folder, which holds the key of the device. */
  own: string;
  /** Another folder, which the program has to prove that it cannot reach. */
  proof: string;
}

export function wayPlaces(dataDir: string): WayPlaces {
  const programs = join(dataDir, "guest-way");
  return { programs, own: join(programs, "own"), proof: join(programs, "proof") };
}

/** Whether the program's folder holds the key of a device in somebody's Tailscale network. */
export const holdsDevice = (own: string): boolean => existsSync(join(own, "device"));
