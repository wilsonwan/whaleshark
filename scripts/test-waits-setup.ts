import { vi } from "vite-plus/test";
import { patient } from "./test-waits.ts";

vi.waitFor = patient(vi.waitFor);
