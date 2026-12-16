import { useSyncExternalStore } from "react";
import { storedChoice } from "../ui/stored-choice";

const sendRecordings = storedChoice("whaleshark.sendRecordings", ["off", "on"]);

export function useSendRecordings() {
  return useSyncExternalStore(sendRecordings.subscribe, sendRecordings.read) === "on";
}

export const sendsRecordings = () => sendRecordings.read() === "on";

export function setSendRecordings(on: boolean) {
  sendRecordings.set(on ? "on" : "off");
}
