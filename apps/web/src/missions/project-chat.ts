import { isRecord, keptOnDevice, yesNo } from "./kept";

/** How this device shows the chats of all projects. */
interface ProjectChat {
  /** Whether the steps of the coordinator stand in them. */
  steps: boolean;
}

const kept = keptOnDevice("whaleshark.project-chat", (stored): ProjectChat => ({
  steps: yesNo(isRecord(stored) ? stored.steps : null, false),
}));

export const useProjectChat = kept.use;
export const changeProjectChat = kept.keep;
