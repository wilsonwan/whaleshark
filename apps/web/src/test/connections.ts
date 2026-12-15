import { waitFor } from "@testing-library/react";
import { expect } from "vite-plus/test";
import type { SessionSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";

export async function machinesConnected(source: SessionSource, count: number) {
  await waitFor(() =>
    expect(source.getState()?.machines.filter((m) => ready(m.connection))).toHaveLength(count),
  );
}
