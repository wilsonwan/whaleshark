export const hubTakeStates = ["taken", "gone", "not-running", "busy", "invalid"] as const;
export type HubTakeState = (typeof hubTakeStates)[number];

export const hubTakeLine = (state: HubTakeState) => `WHALESHARK-HUB 1 ${state}\n`;

/** Reads the line above from what the program printed, whatever a login shell printed before it. */
export function readHubTakeLine(output: string): HubTakeState | undefined {
  const [, state] = /^WHALESHARK-HUB 1 ([a-z-]+)$/m.exec(output) ?? [];
  return hubTakeStates.find((known) => known === state);
}

/** The most bytes on the line that hands notices over. A full batch takes less. */
export const maxHubTakeBytes = 256 * 1024;
