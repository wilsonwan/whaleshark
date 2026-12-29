import { missionNoticeLevels, type MissionNoticeLevel } from "@whaleshark/protocol";
import { Bell } from "lucide-react";
import { MenuChoice, MenuSubmenu } from "../ui/Menu";
import type { Project } from "./acts";

const words: Record<MissionNoticeLevel, { label: string; detail: string }> = {
  all: { label: "Everything", detail: "Also when a thread ends a turn" },
  "coordinator-and-needs-you": {
    label: "Coordinator and what needs you",
    detail: "Its messages, and when a thread waits for you",
  },
  coordinator: { label: "Coordinator only", detail: "Not when a thread waits for you" },
  "needs-you": {
    label: "Only what needs you",
    detail: "Questions, permissions, failures and a reached goal",
  },
  nothing: { label: "Nothing", detail: "The marks in the app stay" },
};
/** The levels with their words, from the most to the least. */
export const noticeLevels = missionNoticeLevels.map((value) => ({ value, ...words[value] }));

/** How much a project notifies. A server that does not know of it has no such choice. */
export function NoticeMenu({
  project: { data, isAway },
  onChange,
}: {
  project: Project;
  onChange: (level: MissionNoticeLevel) => void;
}) {
  if (data.notify === undefined) return null;
  const chosen = noticeLevels.find(({ value }) => value === data.notify);
  return (
    <MenuSubmenu label="Notifications" icon={<Bell />} end={chosen?.label} disabled={isAway}>
      <MenuChoice
        label="Notifications"
        options={noticeLevels}
        value={chosen?.value}
        disabled={isAway}
        onChange={onChange}
      />
    </MenuSubmenu>
  );
}
