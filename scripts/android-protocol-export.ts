import { renameSync, rmSync, writeFileSync } from "node:fs";
import {
  eventExamples,
  maxStreamControlBody,
  maxStreamDataBody,
  encodeStreamControl,
  encodeStreamData,
  itemExamples,
  maxAgentIdLength,
  maxAppTextLength,
  maxEntityIdLength,
  maxEpochLength,
  maxFeatureNameLength,
  maxFeatures,
  maxFrameLength,
  maxForgeCommentLength,
  maxForgeLogBytes,
  maxFrameLengthBeforeHello,
  maxMachineNameLength,
  maxModeIdLength,
  maxPathLength,
  maxProjectNameLength,
  maxProjectTrustLength,
  maxRequestIdLength,
  maxRequestKindLength,
  maxItemIdLength,
  maxNoticeLength,
  maxHoldReasonLength,
  maxTitleLength,
  maxTitleInputLength,
  maxSnoozeMs,
  maxRequestTitleLength,
  maxRequestReasonLength,
  minChoices,
  maxChoices,
  maxChoiceIdLength,
  maxChoiceLabelLength,
  maxToolNameLength,
  maxQuestions,
  maxQuestionTextLength,
  maxQuestionHeaderLength,
  maxOptions,
  maxOptionLabelLength,
  maxOptionDescriptionLength,
  maxWrittenLength,
  maxAgents,
  maxSetupTextBytes,
  maxSetupOutputBytes,
  maxSetupLinkLength,
  maxActiveSetups,
  maxEndedSetups,
  maxAgentTextLength,
  maxOfferedModes,
  maxModels,
  maxModelIdLength,
  maxModelNameLength,
  maxModelDescriptionLength,
  maxThinkingLevels,
  maxThinkingLevelIdLength,
  maxThinkingLevelNameLength,
  maxCompactionErrorLength,
  maxCommands,
  maxCommandNameLength,
  maxCommandHintLength,
  maxCommandDescriptionLength,
  maxFilesEntriesRead,
  maxFilesListed,
  maxFilesListedBytes,
  maxFilePageBytes,
  maxFileVersionLength,
  maxSearchQueryLength,
  maxSearchLines,
  maxSearchLinesPerFile,
  maxSearchFiles,
  maxSearchBytes,
  maxSearchLineLength,
  searchContextBefore,
  maxFindQueryLength,
  maxFindPaths,
  maxMessageLength,
  maxQueueEntryIdLength,
  maxQueueEntryKindLength,
  maxAttachmentIdLength,
  maxAttachmentNameLength,
  maxMessageAttachments,
  maxImageBytes,
  maxDataBytes,
  maxUploadTransfer,
  maxFileBytes,
  maxMessageAttachmentBytes,
  maxPageHtmlBytes,
  maxPageTitleLength,
  maxPagesPerSession,
  messageExamples,
  methodExamples,
  protocolMajor,
  sessionStates,
  unknownItemExamples,
  setupLinkSchema,
} from "../packages/protocol/src/index.ts";

export const maxExportBytes = 4 * 1024 * 1024;

export interface ExportSource {
  protocolMajor: number;
  limits: Readonly<Record<string, number>>;
  sessionStates: readonly string[];
  messages: Readonly<Record<string, readonly unknown[]>>;
  methods: Readonly<Record<string, { params: readonly unknown[]; result: readonly unknown[] }>>;
  events: Readonly<Record<string, readonly unknown[]>>;
  streamFrames: readonly number[][];
  items: readonly unknown[];
  unknownItems: readonly unknown[];
}

export const packageSource: ExportSource = {
  protocolMajor,
  limits: {
    maxFrameLength,
    maxForgeCommentLength,
    maxForgeLogBytes,
    maxFrameLengthBeforeHello,
    maxFeatures,
    maxFeatureNameLength,
    maxAppTextLength,
    maxEntityIdLength,
    maxEpochLength,
    maxMachineNameLength,
    maxProjectNameLength,
    maxPathLength,
    maxProjectTrustLength,
    maxModeIdLength,
    maxAgentIdLength,
    maxRequestKindLength,
    maxItemIdLength,
    maxNoticeLength,
    maxHoldReasonLength,
    maxTitleLength,
    maxTitleInputLength,
    maxSnoozeMs,
    maxRequestTitleLength,
    maxRequestReasonLength,
    minChoices,
    maxChoices,
    maxChoiceIdLength,
    maxChoiceLabelLength,
    maxToolNameLength,
    maxQuestions,
    maxQuestionTextLength,
    maxQuestionHeaderLength,
    maxOptions,
    maxOptionLabelLength,
    maxOptionDescriptionLength,
    maxWrittenLength,
    maxAgents,
    maxSetupTextBytes,
    maxSetupOutputBytes,
    maxSetupLinkLength,
    maxActiveSetups,
    maxEndedSetups,
    maxAgentTextLength,
    maxOfferedModes,
    maxModels,
    maxModelIdLength,
    maxModelNameLength,
    maxModelDescriptionLength,
    maxThinkingLevels,
    maxThinkingLevelIdLength,
    maxThinkingLevelNameLength,
    maxCompactionErrorLength,
    maxCommands,
    maxCommandNameLength,
    maxCommandHintLength,
    maxCommandDescriptionLength,
    maxFilesEntriesRead,
    maxFilesListed,
    maxFilesListedBytes,
    maxFilePageBytes,
    maxFileVersionLength,
    maxSearchQueryLength,
    maxSearchLines,
    maxSearchLinesPerFile,
    maxSearchFiles,
    maxSearchBytes,
    maxSearchLineLength,
    searchContextBefore,
    maxFindQueryLength,
    maxFindPaths,
    maxMessageLength,
    maxQueueEntryIdLength,
    maxQueueEntryKindLength,
    maxAttachmentIdLength,
    maxAttachmentNameLength,
    maxMessageAttachments,
    maxImageBytes,
    maxDataBytes,
    maxUploadTransfer,
    maxFileBytes,
    maxMessageAttachmentBytes,
    maxPageHtmlBytes,
    maxPageTitleLength,
    maxPagesPerSession,
    maxRequestIdLength,
    maxStreamControlBody,
    maxStreamDataBody,
  },
  sessionStates,
  messages: messageExamples,
  methods: methodExamples,
  events: eventExamples,
  streamFrames: [
    [...encodeStreamControl({ type: "result", stream: 1, code: "ok" })],
    [...encodeStreamData(1, new Uint8Array([0, 255]))],
  ],
  items: itemExamples,
  unknownItems: unknownItemExamples,
};

/** The export as JSON text. Throws when a name has no examples or the text is over `maxExportBytes`. */
export function exportText(source: ExportSource = packageSource): string {
  const counts = [
    ...Object.entries(source.messages).map(([name, list]) => [name, list.length] as const),
    ...Object.entries(source.methods).map(
      ([name, { params, result }]) => [name, Math.min(params.length, result.length)] as const,
    ),
    ...Object.entries(source.events).map(([name, list]) => [name, list.length] as const),
  ];
  for (const [name, count] of counts) {
    if (count === 0) throw new Error(`${name} has no examples`);
  }
  const text = JSON.stringify({
    protocolMajor: source.protocolMajor,
    limits: source.limits,
    sessionStates: source.sessionStates,
    messages: source.messages,
    methods: source.methods,
    events: source.events,
    streamFrames: source.streamFrames,
    items: source.items,
    unknownItems: source.unknownItems,
    setupLinks: [
      "https://[fe80::1%25eth0]/",
      "https://sso_host.example/login",
      "https://example.test/?scope=a|b",
    ].map((address) => ({ address, valid: setupLinkSchema.safeParse(address).success })),
  });
  const bytes = Buffer.byteLength(text);
  if (bytes > maxExportBytes) {
    throw new Error(`The export is ${bytes} bytes, over the limit of ${maxExportBytes}`);
  }
  return text;
}

/** Writes the export to `path` whole. When it fails, it throws and leaves no file at `path`. */
export function writeExport(path: string, source: ExportSource = packageSource): void {
  const partial = `${path}.partial`;
  rmSync(path, { force: true });
  try {
    writeFileSync(partial, exportText(source));
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
}
