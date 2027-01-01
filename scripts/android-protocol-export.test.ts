import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  cloneCommandExamples,
  threadNameExamples,
  eventExamples,
  forEveryDeviceExamples,
  forgeCommentFooter,
  hiddenKeyExamples,
  keyShapeExamples,
  machineIcons,
  meetingExamples,
  messageExamples,
  methodExamples,
  newestSettingExamples,
  nextStampExamples,
  nextTimeExamples,
  protocolMajor,
  savedSettings,
  serverFeatures,
  sessionStates,
  settingOfPartsExamples,
} from "../packages/protocol/src/index.ts";
import {
  exportText,
  maxExportBytes,
  packageSource,
  writeExport,
} from "./android-protocol-export.ts";

const entry = new URL("./android-protocol-examples.ts", import.meta.url);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-protocol-export-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function runEntry(out: string): Buffer {
  execFileSync(process.execPath, [entry.pathname, out]);
  return readFileSync(out);
}

test("the export holds the major, the limits, the states and every example of every name", () => {
  const exported = JSON.parse(exportText());
  expect(exported.forgeCommentFooter).toBe(forgeCommentFooter);
  expect(exported.protocolMajor).toBe(protocolMajor);
  expect(exported.nextTimes).toEqual(nextTimeExamples);
  expect(exported.limits).toEqual({
    maxFrameLength: 16 * 1024 * 1024,
    maxFrameLengthBeforeHello: 64 * 1024,
    maxFeatures: 256,
    maxFeatureNameLength: 64,
    maxAppTextLength: 100,
    maxEntityIdLength: 200,
    maxEpochLength: 100,
    maxMachineNameLength: 255,
    maxMachineIconLength: 32,
    maxAwakeProblemLength: 32,
    maxDisplayNameLength: 64,
    maxProjectNameLength: 100,
    maxPathLength: 4096,
    maxProjectTrustLength: 64,
    maxModeIdLength: 64,
    maxAgentIdLength: 64,
    maxRequestKindLength: 64,
    maxItemIdLength: 100,
    maxNoticeLength: 4000,
    maxRulesShownLength: 4000,
    maxHoldReasonLength: 80,
    maxBackgroundEntries: 32,
    maxBackgroundTextLength: 200,
    maxTitleLength: 100,
    maxTitleInputLength: 1000,
    maxArchivedPageSessions: 50,
    maxArchivedQueryLength: 200,
    maxFoundLineLength: 400,
    maxFoundPieces: 64,
    maxFoundSessions: 50,
    maxGetSessions: 100,
    maxSnoozeMs: 366 * 24 * 60 * 60 * 1000,
    maxRequestTitleLength: 200,
    maxRequestReasonLength: 4000,
    maxSecretLabelLength: 100,
    maxSecretReasonLength: 1000,
    minSecretLength: 4,
    maxSecretBytes: 8192,
    minChoices: 2,
    maxChoices: 8,
    maxChoiceIdLength: 64,
    maxChoiceLabelLength: 100,
    maxToolNameLength: 200,
    maxQuestions: 8,
    maxQuestionTextLength: 4000,
    maxQuestionHeaderLength: 100,
    maxOptions: 16,
    maxOptionLabelLength: 200,
    maxOptionDescriptionLength: 4000,
    maxWrittenLength: 10000,
    maxAgents: 64,
    maxSetupTextBytes: 256 * 1024,
    maxSetupLogBytes: 32 * 1024,
    maxSetupOutputBytes: 64 * 1024,
    maxSetupLinkLength: 2048,
    maxActiveSetups: 4,
    maxEndedSetups: 8,
    maxSetupQuestionLength: 300,
    maxSetupOptions: 30,
    maxAgentTextLength: 1024,
    maxOfferedModes: 64,
    maxModels: 100,
    maxModelIdLength: 100,
    maxModelNameLength: 200,
    maxModelDescriptionLength: 1000,
    maxThinkingLevels: 10,
    maxThinkingLevelIdLength: 32,
    maxThinkingLevelNameLength: 100,
    maxCompactionErrorLength: 4000,
    maxSubagentNameLength: 100,
    maxSubagentDescriptionLength: 1000,
    maxSubagentTaskLength: 4000,
    maxSubagentSteps: 64,
    maxSubagentToolLength: 200,
    maxSubagentSummaryLength: 400,
    maxSubagentResultLength: 16_000,
    maxSubagentErrorLength: 1000,
    maxSubagentDepth: 16,
    maxCommands: 500,
    maxCommandNameLength: 100,
    maxCommandHintLength: 200,
    maxCommandDescriptionLength: 1000,
    maxFilesEntriesRead: 20_000,
    maxFilesListed: 5000,
    maxFilesListedBytes: 8 * 1024 * 1024,
    maxFilePageBytes: 1024 * 1024,
    maxImagePageBytes: 256 * 1024,
    maxReadImageBytes: 10 * 1024 * 1024,
    maxFileVersionLength: 200,
    maxSearchQueryLength: 1000,
    maxSearchLines: 2000,
    maxSearchLinesPerFile: 100,
    maxSearchFiles: 500,
    maxSearchBytes: 8 * 1024 * 1024,
    maxSearchLineLength: 400,
    searchContextBefore: 100,
    maxFindQueryLength: 200,
    maxFindPaths: 50,
    maxLocatedNames: 100,
    maxSessionPoints: 50,
    maxLostPaths: 100,
    maxMessageLength: 100000,
    maxQueueEntryIdLength: 64,
    maxQueueEntryKindLength: 64,
    maxAttachmentIdLength: 64,
    maxAttachmentNameLength: 255,
    maxMessageAttachments: 100,
    maxImageBytes: 10 * 1024 * 1024,
    maxDataBytes: 1024 * 1024,
    maxUploadTransfer: 2_147_483_647,
    maxFileBytes: 50 * 1024 * 1024,
    maxMessageAttachmentBytes: 100 * 1024 * 1024,
    maxPageErrorLength: 300,
    maxPageErrors: 5,
    maxPageHtmlBytes: 4 * 1024 * 1024,
    maxPictureBytes: 300 * 1024,
    maxVisualChecks: 4,
    visualCheckDeadlineMs: 10_000,
    maxPageTitleLength: 120,
    maxPageVersions: 10,
    maxPagesPerSession: 50,
    maxDictationModels: 64,
    maxDictationModelIdLength: 64,
    maxDictationModelTextLength: 100,
    maxDownloadMessageLength: 300,
    maxEngineMessageLength: 500,
    maxDownloadCodeLength: 64,
    dictationSampleRate: 16_000,
    maxAudioChunkSamples: 16_000,
    maxDictationRecordingSamples: 9_600_000,
    maxPieceTextLength: 4_000,
    maxPreviewTentativeLength: 1_000,
    maxDictationEndMessageLength: 300,
    maxDictationIdLength: 64,
    maxPcmLength: 42_668,
    readAloudSampleRate: 24_000,
    maxReadAloudTextLength: 20_000,
    maxReadAloudPieces: 2000,
    maxReadAloudAudioLength: 3_840_000,
    maxReadAloudVoices: 64,
    maxReadAloudIdLength: 64,
    maxReadAloudTextFieldLength: 100,
    maxCloudVoices: 1000,
    maxCloudVoiceLength: 200,
    maxStandingNotifications: 100,
    maxRequestIdLength: 64,
    maxBaseNameBytes: 255,
    maxForgeCommentLength: 65_503,
    maxStreamControlBody: 2048,
    maxStreamDataBody: 16388,
    maxForwardStreams: 64,
    reservedStreamBytes: 2048,
    streamWindow: 64 * 1024,
    computerStreamWindow: 256 * 1024,
    maxStreamOutput: 256 * 1024,
    maxSessionPorts: 50,
    maxPortProgramLength: 64,
    maxForgeLogBytes: 1024 * 1024,
    maxForgeLogEndBytes: 32 * 1024,
    maxForgeLogEndLines: 40,
    maxGitDiffLines: 20_000,
    maxGitDiffLineLength: 10_000,
  });
  expect(exported.streamFrames.map((bytes: number[]) => bytes[4])).toEqual([3, 4]);
  expect(exported.streamFrames[1]).toEqual([0, 0, 0, 7, 4, 0, 0, 0, 1, 0, 255]);
  expect(exported.machineIcons).toEqual([...machineIcons]);
  expect(exported.settingsSync).toEqual({
    newest: newestSettingExamples,
    nextStamps: nextStampExamples,
    forEveryDevice: forEveryDeviceExamples,
    ofParts: settingOfPartsExamples,
    meetings: meetingExamples,
  });
  expect(Object.keys(exported.savedSettings)).toEqual(Object.keys(savedSettings));
  expect(exported.savedSettings.theme).toEqual({
    belongs: "everywhere",
    perComputer: false,
    kind: "one-of",
    values: ["system", "light", "dark"],
    initial: "system",
  });
  expect(exported.serverFeatures).toEqual(serverFeatures);
  expect(exported.sessionStates).toEqual([...sessionStates]);
  expect(Object.keys(exported.messages).sort()).toEqual(Object.keys(messageExamples).sort());
  expect(Object.keys(exported.methods).sort()).toEqual(Object.keys(methodExamples).sort());
  expect(Object.keys(exported.events).sort()).toEqual(Object.keys(eventExamples).sort());
  expect(exported.messages).toEqual(JSON.parse(JSON.stringify(messageExamples)));
  expect(exported.cloneCommands).toEqual(cloneCommandExamples);
  expect(exported.threadNames).toEqual(threadNameExamples);
  expect(exported.keyShapes).toEqual(keyShapeExamples);
  expect(exported.hiddenKeys).toEqual(hiddenKeyExamples);
  expect(exported.methods).toEqual(JSON.parse(JSON.stringify(methodExamples)));
  expect(exported.events).toEqual(JSON.parse(JSON.stringify(eventExamples)));
  expect(exported.setupLinks).toEqual([
    { address: "https://[fe80::1%25eth0]/", valid: false },
    { address: "https://sso_host.example/login", valid: true },
    { address: "https://example.test/?scope=a|b", valid: true },
  ]);
  expect(exported.items.length).toBeGreaterThan(0);
  expect(exported.unknownItems.length).toBeGreaterThan(0);
});

test("the script writes the same bytes on every run, under the bound", () => {
  const first = runEntry(join(root, "first.json"));
  const second = runEntry(join(root, "second.json"));
  expect(first.equals(second)).toBe(true);
  expect(first.length).toBeGreaterThan(0);
  expect(first.length).toBeLessThanOrEqual(maxExportBytes);
  expect(JSON.parse(first.toString("utf8"))).toEqual(JSON.parse(exportText()));
});

test("an export over the bound fails and leaves no file", () => {
  const out = join(root, "examples.json");
  writeFileSync(out, "an older export");
  const huge = { ...packageSource, items: ["x".repeat(maxExportBytes)] };
  expect(() => writeExport(out, huge)).toThrow(/over the limit/);
  expect(existsSync(out)).toBe(false);
  expect(existsSync(`${out}.partial`)).toBe(false);
});

test("an export just under the bound is written", () => {
  const out = join(root, "examples.json");
  const base = Buffer.byteLength(exportText({ ...packageSource, items: [""] }));
  const filler = "x".repeat(maxExportBytes - base);
  writeExport(out, { ...packageSource, items: [filler] });
  expect(readFileSync(out).length).toBe(maxExportBytes);
});

test("a name without examples fails the export", () => {
  expect(() =>
    exportText({ ...packageSource, events: { ...packageSource.events, "directory.changed": [] } }),
  ).toThrow("directory.changed has no examples");
  expect(() =>
    exportText({
      ...packageSource,
      methods: { ...packageSource.methods, ping: { params: [{}], result: [] } },
    }),
  ).toThrow("ping has no examples");
  expect(() =>
    exportText({ ...packageSource, messages: { ...packageSource.messages, bye: [] } }),
  ).toThrow("bye has no examples");
});

test("the script fails loudly without its argument", () => {
  expect(() => execFileSync(process.execPath, [entry.pathname], { stdio: "pipe" })).toThrow(
    /Expected one argument/,
  );
});
