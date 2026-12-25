import {
  guestLoansFeature,
  guestsFeature,
  guestsOutsideFeature,
  type GuestLink,
  type GuestLoan,
  type Guests,
  type GuestsOutside,
  type Params,
} from "@whaleshark/protocol";
import { hubFeatures, type Computer } from "../hub/test-hub";

const hour = 3_600_000;
const terms = { hour, day: 24 * hour, week: 7 * 24 * hour };

export const closedWay: GuestsOutside = { to: "here", is: "off", notes: [], signedIn: false };

/** Lets a computer answer for guest links as the real server does, as the hub or as another one. */
export function withGuests(
  computer: Computer,
  {
    isHub = true,
    features = [guestsFeature, guestLoansFeature, guestsOutsideFeature],
  }: { isHub?: boolean; features?: string[] } = {},
) {
  let state: Guests = isHub
    ? { on: true, links: [], outside: closedWay }
    : { on: false, links: [], loans: [] };
  let count = 0;
  const id = (letter: string) => letter + String(++count).padStart(15, "0");
  const tell = (change: Partial<Guests>) => {
    state = { ...state, ...change };
    computer.emit({ name: "guests.changed", data: state });
  };
  const linkOf = (
    { session, name, scope, lasts = "day", from }: Params<"guests.make">,
    change: Partial<GuestLink> = {},
  ): GuestLink => ({
    id: id("L"),
    session,
    ...(from && { from }),
    name,
    scope,
    lasts,
    suggest: false,
    madeAt: Date.now(),
    until: Date.now() + terms[lasts],
    openedAt: null,
    lastSeenAt: null,
    watching: 0,
    ...change,
  });
  const made = (link: GuestLink) => ({
    link,
    address: `https://shelf.example.ts.net/g/${link.id}#made-up-secret`,
  });
  Object.assign(computer.answers, {
    "guests.subscribe": () => state,
    "guests.switch": ({ on }: Params<"guests.switch">) => {
      tell(on ? { on } : { on, links: [], outside: closedWay });
      return {};
    },
    "guests.outside": ({ to, forget }: Params<"guests.outside">) => {
      tell({ links: [], outside: { ...closedWay, to, is: to === "here" ? "off" : "ready" } });
      return { forget };
    },
    "guests.lookAgain": () => ({}),
    "guests.make": (params: Params<"guests.make">) => {
      const link = linkOf(params);
      tell({ links: [...state.links, link] });
      return made(link);
    },
    "guests.renew": ({ link: old, loan }: Params<"guests.renew">) => {
      const before = state.links.find((one) => one.id === old)!;
      const { session, name, scope, lasts, from } = before;
      const next = linkOf({
        session,
        name,
        scope,
        lasts,
        suggest: false,
        files: false,
        ...(from &&
          loan !== undefined && {
            from: {
              ...from,
              loan,
            },
          }),
      });
      tell({ links: [...state.links.filter((one) => one !== before), next] });
      return made(next);
    },
    "guests.stop": ({ link }: Params<"guests.stop">) => {
      tell({ links: state.links.filter((one) => one.id !== link) });
      return {};
    },
    "guests.lend": ({ session, name, scope, lasts = "day" }: Params<"guests.lend">) => {
      const until = Date.now() + terms[lasts];
      const loan: GuestLoan = {
        id: id("B"),
        session,
        name,
        scope,
        lasts,
        until,
        used: false,
        watching: 0,
      };
      tell({ loans: [...(state.loans ?? []), loan] });
      return { loan };
    },
    "guests.takeBack": ({ loan }: Params<"guests.takeBack">) => {
      tell({ loans: (state.loans ?? []).filter((one) => one.id !== loan) });
      return {};
    },
  });
  computer.connect([...hubFeatures, ...features]);
  return {
    tell,
    state: () => state,
    linkOf: (session: string, name: string, change: Partial<GuestLink> = {}) =>
      linkOf({ session, name, scope: "new", lasts: "day", suggest: false, files: false }, change),
  };
}
