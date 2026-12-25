import type { MissionNews } from "@whaleshark/protocol";

/** Goes with the start of a session that belongs to a mission. It runs inside the transaction. */
export const missionLink = Symbol("mission session");
export interface MissionLink {
  created: (session: string) => void;
}

/** Goes with the message that wakes a coordinator. `accepted` runs inside the transaction. */
export const missionNews = Symbol("mission news");
export interface NewsDelivery {
  news: MissionNews;
  accepted: () => void;
}

export const linkOf = (params: object) => (params as { [missionLink]?: MissionLink })[missionLink];

export const newsOf = (params: object) => (params as { [missionNews]?: NewsDelivery })[missionNews];
