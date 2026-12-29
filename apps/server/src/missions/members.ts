import type { Member } from "./store.ts";

const placeOf = (mission: string, part: string | null) => `${mission} ${part ?? ""}`;

/** The sessions of all missions by their id, in the order in which they joined. */
export class Members extends Map<string, Member> {
  readonly #byMission = new Map<string, Set<Member>>();
  readonly #byPart = new Map<string, Set<Member>>();

  override set(session: string, member: Member): this {
    this.delete(session);
    add(this.#byMission, member.mission, member);
    add(this.#byPart, placeOf(member.mission, member.part), member);
    return super.set(session, member);
  }

  override delete(session: string): boolean {
    const member = this.get(session);
    if (!member) return false;
    this.#byMission.get(member.mission)?.delete(member);
    this.#byPart.get(placeOf(member.mission, member.part))?.delete(member);
    return super.delete(session);
  }

  ofMission(mission: string): Member[] {
    return [...(this.#byMission.get(mission) ?? [])];
  }

  /** Those of one part, or with null the coordinator. */
  ofPart(mission: string, part: string | null): Member[] {
    return [...(this.#byPart.get(placeOf(mission, part)) ?? [])];
  }
}

function add(places: Map<string, Set<Member>>, place: string, member: Member): void {
  const others = places.get(place);
  if (others) others.add(member);
  else places.set(place, new Set([member]));
}
