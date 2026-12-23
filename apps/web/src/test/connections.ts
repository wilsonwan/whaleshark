import { ready } from "../sessions";
import { waitFor } from "@testing-library/react";
import { expect } from "vite-plus/test";
import type { SessionSource } from "../sessions";

export async function machinesConnected(source: SessionSource, count: number) {
  await waitFor(() =>
    expect(source.getState()?.machines.filter((m) => ready(m.connection))).toHaveLength(count),
  );
}
