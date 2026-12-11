import type { DictationModel, ModelDownload } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { downloadNews, downloadPercent, formatSize } from "./display";
import { sampleModels } from "./mock-source";

describe("sizes", () => {
  test("MB below 1 GB, and GB to two places from 1 GB up, in decimal units", () => {
    expect(formatSize(527797280)).toBe("528 MB");
    expect(formatSize(999_000_000)).toBe("999 MB");
    expect(formatSize(1_000_000_000)).toBe("1.00 GB");
    expect(formatSize(2352361856)).toBe("2.35 GB");
  });

  test("a download's percent is whole, and 0 when the total is not known", () => {
    expect(downloadPercent(216898519, 528000000)).toBe(41);
    expect(downloadPercent(5, 0)).toBe(0);
    expect(downloadPercent(10, 5)).toBe(100);
  });
});

describe("download news", () => {
  const models = (download: ModelDownload): DictationModel[] => [{ ...sampleModels[0]!, download }];
  const name = sampleModels[0]!.name;

  test("tells of a start, an end and a failure, and nothing of progress", () => {
    const downloading = models({ state: "downloading", received: 0, total: 10 });
    expect(downloadNews(models({ state: "absent" }), downloading)).toEqual([`Downloading ${name}`]);
    expect(
      downloadNews(downloading, models({ state: "downloading", received: 5, total: 10 })),
    ).toEqual([]);
    expect(downloadNews(downloading, models({ state: "ready" }))).toEqual([
      `${name} is downloaded`,
    ]);
    expect(
      downloadNews(downloading, models({ state: "failed", code: "no_space", message: "Full" })),
    ).toEqual([`The download of ${name} failed: Full`]);
  });

  test("a model deleted or one it did not know before is not news", () => {
    expect(downloadNews(models({ state: "ready" }), models({ state: "absent" }))).toEqual([]);
    expect(downloadNews([], models({ state: "ready" }))).toEqual([]);
  });
});
