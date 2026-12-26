import type { KeyboardEvent } from "react";
import { useDesktop } from "../connection";
import { useSavedSetting } from "../saved-settings";

export function useReturnStartsLine() {
  return useSavedSetting("composer.returnKey")[0] === "newline";
}

export function useModifiedReturn() {
  const { platform } = useDesktop();
  const mac = platform ? platform === "macos" : navigator.userAgent.includes("Macintosh");
  return mac ? "Cmd+Enter" : "Ctrl+Enter";
}

export function useSendKey() {
  const modified = useModifiedReturn();
  return useReturnStartsLine() ? modified : "Enter";
}

export function submitOnReturn(
  event: KeyboardEvent<HTMLTextAreaElement>,
  startsLine: boolean,
  submit: () => void,
  alternate?: () => void,
) {
  if (
    event.key !== "Enter" ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229
  )
    return;
  const other = event.altKey && alternate;
  if (!other && !event.ctrlKey && !event.metaKey && startsLine) return;
  event.preventDefault();
  if (!event.repeat) (other || submit)();
}
