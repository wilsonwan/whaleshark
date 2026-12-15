import { Bot, MonitorSmartphone } from "lucide-react";

export const comingSoon = {
  bots: { name: "Bots", icon: Bot },
  "continue-in": { name: "Continue in", icon: MonitorSmartphone },
} as const;

export type ComingSoonFeature = keyof typeof comingSoon;
