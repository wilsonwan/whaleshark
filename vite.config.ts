import { defineConfig } from "vite-plus";
import { BaseSequencer, type TestSpecification } from "vite-plus/test/node";
import {
  assignShards,
  comparePaths,
  loadDurations,
  normalizeTestPath,
  resolveCiMaxWorkers,
  resolveWeights,
  testFilePatterns,
} from "./scripts/test-shards.ts";

// Tests named *.dom.test.ts(x) need a DOM and run under jsdom. All others run in Node.
const domTests = "apps/*/src/**/*.dom.test.{ts,tsx}";

class DurationSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const root = this.ctx.config.root;
    const byPath = new Map<string, TestSpecification[]>();
    for (const spec of files) {
      const rel = normalizeTestPath(spec.moduleId, root);
      const list = byPath.get(rel);
      if (list) list.push(spec);
      else byPath.set(rel, [spec]);
    }
    const assigned = assignShards([...byPath.keys()], loadDurations(), count)[index - 1] ?? [];
    return assigned.flatMap((rel) => byPath.get(rel) ?? []);
  }

  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const root = this.ctx.config.root;
    const relBySpec = new Map(files.map((spec) => [spec, normalizeTestPath(spec.moduleId, root)]));
    const weights = resolveWeights([...relBySpec.values()], loadDurations());
    return [...files].sort((a, b) => {
      const relA = relBySpec.get(a)!;
      const relB = relBySpec.get(b)!;
      const diff = (weights.get(relB) ?? 0) - (weights.get(relA) ?? 0);
      return diff !== 0 ? diff : comparePaths(relA, relB);
    });
  }
}

const maxWorkers = resolveCiMaxWorkers(process.env);

export default defineConfig({
  fmt: { ignorePatterns: ["apps/android/**"] },
  lint: {
    ignorePatterns: ["apps/android/**"],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    ...(maxWorkers !== undefined ? { maxWorkers } : {}),
    sequence: { sequencer: DurationSequencer },
    projects: [
      {
        test: {
          name: "node",
          include: [...testFilePatterns],
          exclude: [domTests],
        },
      },
      {
        test: {
          name: "dom",
          include: [domTests],
          environment: "jsdom",
          setupFiles: ["apps/web/src/test/dom-setup.ts"],
        },
      },
    ],
  },
});
