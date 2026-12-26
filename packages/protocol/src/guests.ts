import { z } from "zod";
import { plainNameSchema } from "./computers.ts";
import { entityIdSchema, serverIdSchema } from "./directory.ts";
import { boundedText, safeCount } from "./messages.ts";
import { appIdSchema } from "./settings-sync.ts";

/** A server that announces it can let a guest watch one session in a browser, as the hub. */
export const guestsFeature = "guests";
/** A server that announces it lends its sessions to the hub, and shares lent ones as the hub. */
export const guestLoansFeature = "guest-loans";
/** A server that announces it can open its guest links to people outside of its computer. */
export const guestsOutsideFeature = "guests-outside";
/** Both sides announce it when notices about guest links can be shown. */
export const guestNoticesFeature = "guest-notices";

/** The most links that work at one time. */
export const maxGuestLinks = 10;
/** The most loans of one computer at one time. A link that is renewed has two for a moment. */
export const maxGuestLoans = 20;
export const maxGuestNameLength = 60;
/** The most characters in a suggestion of a guest. */
export const maxGuestSuggestionLength = 4000;

const linkId = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
const loanId = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
const suggestionId = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
const name = plainNameSchema(maxGuestNameLength);
/** `all`: the whole session. `new`: only what comes after the link was made. */
const scope = z.enum(["all", "new"]);
const lasts = z.enum(["hour", "day", "week"]);
export type GuestLinkLasts = z.output<typeof lasts>;

/** A session of another computer, which its person lent there with `guests.lend`. */
const fromSchema = z.object({ computer: serverIdSchema, loan: loanId });

const guestLinkSchema = z.object({
  id: linkId,
  session: entityIdSchema,
  /** Where the session is lent from. Absent for a session of the hub itself. */
  from: fromSchema.optional(),
  /** Who the person made it for. The guest does not see it. */
  name,
  scope,
  lasts,
  /** Whether the guest may send suggestions. */
  suggest: z.boolean(),
  madeAt: safeCount(),
  until: safeCount(),
  /** When a browser opened it. No other browser can from then on. Null before that. */
  openedAt: safeCount().nullable(),
  /** When a page of it was last open, or null. */
  lastSeenAt: safeCount().nullable(),
  /** How many pages show it now. */
  watching: safeCount(),
  /** Why the guest cannot be served now or sees nothing new, in words for the person. */
  problem: boundedText(300).optional(),
  /** What the guest suggests, until the person takes it over or dismisses it. */
  suggestion: z
    .object({ id: suggestionId, text: boundedText(maxGuestSuggestionLength), at: safeCount() })
    .optional(),
});
export type GuestLink = z.output<typeof guestLinkSchema>;

const guestLoanSchema = z.object({
  id: loanId,
  session: entityIdSchema,
  /** Who the person lent it for. */
  name,
  scope,
  lasts,
  until: safeCount(),
  /** Whether the hub was sent a copy. A loan that never was used ends after five minutes. */
  used: z.boolean(),
  /** How many pages show it now, as the hub says. */
  watching: safeCount(),
  /** Why the hub cannot be reached for it, in words for the person. */
  problem: boundedText(300).optional(),
});
export type GuestLoan = z.output<typeof guestLoanSchema>;

/** Whom the links are for: this computer alone, the person's Tailscale network, or everybody. */
const audience = z.enum(["here", "network", "anyone"]);
export type GuestAudience = z.output<typeof audience>;
/** The whole public name of a computer, in lower case. */
const publicName = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
/** Every step that a person takes elsewhere is on a page of Tailscale. */
const stepLink = z
  .string()
  .max(300)
  .regex(/^https:\/\/(?:login\.)?tailscale\.com\/[\x21-\x7e]*$/);

export const outsideSchema = z.object({
  to: audience,
  /**
   * `off`: nobody outside is let in. `ready`: it opens with the next link. `busy`: it goes on by
   * itself. `step`: it waits for the person. `on`: guests are let in. `stopped`: it goes on only
   * after `guests.lookAgain`.
   */
  is: z.enum(["off", "ready", "busy", "step", "on", "stopped"]),
  /** What it does, or what the person has to do, in words for the person. */
  text: boundedText(400).optional(),
  /** Where the person does it. */
  link: stepLink.optional(),
  /** The name that the person is asked to agree to, with `guests.outside`. */
  confirm: publicName.optional(),
  /** The name that the person agreed to. */
  name: publicName.optional(),
  /** What the person should know while guests are let in, in words for the person. */
  notes: z
    .array(
      z.object({
        text: boundedText(400),
        /** Whether the person has to do something. */ act: z.boolean(),
      }),
    )
    .max(5),
  /** Whether this computer holds a sign-in to Tailscale, which `forget` ends. */
  signedIn: z.boolean(),
});
export type GuestsOutside = z.output<typeof outsideSchema>;

const guestsSchema = z.object({
  /** Whether links can be made. A person switches it on, and only on the hub. */
  on: z.boolean(),
  /** Why it cannot be switched on here, in words for the person. */
  closed: boundedText(300).optional(),
  /** The links that work, the oldest first. One that ended is gone. */
  links: z.array(guestLinkSchema).max(maxGuestLinks),
  /** How people outside of this computer are let in. Absent where this is not the hub. */
  outside: outsideSchema.optional(),
  /** The sessions that this computer lends to the hub. Absent on the hub and without one. */
  loans: z.array(guestLoanSchema).max(maxGuestLoans).optional(),
});
export type Guests = z.output<typeof guestsSchema>;

const madeSchema = z.object({
  link: guestLinkSchema,
  /** The link itself, with its secret. The server cannot give it again. */
  address: z.string().max(500),
});

/** A server answers these when it announces the `guests` feature. Only a person may change links. */
export const guestMethods = {
  /** Gives the links, and starts sending each later state as `guests.changed`. */
  "guests.subscribe": { params: z.object({}), result: guestsSchema },
  /** Switching it off stops every link. Fails with `not_allowed` where this is not the hub. */
  "guests.switch": {
    params: z.object({ on: z.boolean(), by: appIdSchema.optional() }),
    result: z.object({}),
  },
  /**
   * Chooses whom the links are for. Whoever is shown a name to agree to calls it again with that
   * name: `conflict` when it is another one by now. With `forget`, which goes with `here` alone, the
   * computer also signs out of Tailscale. Links that were made for another address end. Fails with
   * `not_allowed` where links are switched off, except for `here`.
   */
  "guests.outside": {
    params: z
      .object({
        to: audience,
        name: publicName.optional(),
        forget: z.boolean().default(false),
        by: appIdSchema.optional(),
      })
      .refine(({ to, name, forget }) => (to === "here" ? name === undefined : !forget), {
        error: "expected a name only for people outside, and to forget only without them",
      }),
    result: z.object({}),
  },
  /** Tries once more what waits or stopped, and signs in again where that is what is missing. */
  "guests.lookAgain": { params: z.object({}), result: z.object({}) },
  /**
   * Lends one session of this computer to the hub, for one link. Nothing leaves this computer until
   * the hub asks for the loan by its id. With `renews`, a loan of the same session, "from now on"
   * goes on from where that one began. Fails with `not_allowed` on the hub and where no hub was
   * joined, and with `limit_reached` when there are too many.
   */
  "guests.lend": {
    params: z.object({
      session: entityIdSchema,
      name,
      scope,
      lasts: lasts.default("day"),
      renews: loanId.optional(),
    }),
    result: z.object({ loan: guestLoanSchema }),
  },
  /** Ends a loan at once, and the link that uses it. Without a line to the hub it ends there later. */
  "guests.takeBack": { params: z.object({ loan: loanId }), result: z.object({}) },
  /**
   * Makes a link to one session. Fails with `limit_reached` when there are too many, `conflict` when
   * a guest of this name has one, and `failed` with the reason when guests cannot be served, also
   * when people outside are to be let in and cannot be yet.
   */
  "guests.make": {
    params: z.object({
      session: entityIdSchema,
      name,
      scope,
      lasts: lasts.default("day"),
      suggest: z.boolean().default(false),
      /** For a session of another computer, with what `guests.lend` was given for it there. */
      from: fromSchema.optional(),
      /** Shows changes and files too. Fails with `not_allowed`: no server can do it yet. */
      files: z.boolean().default(false),
    }),
    result: madeSchema,
  },
  /**
   * Stops a link and makes a new one for the same guest, with the same choices and full time. One to
   * a lent session needs another loan of it.
   */
  "guests.renew": {
    params: z.object({ link: linkId, loan: loanId.optional() }),
    result: madeSchema,
  },
  /** Ends a link at once, with what open pages of it show. */
  "guests.stop": { params: z.object({ link: linkId }), result: z.object({}) },
  /** Closes a suggestion, once the person took it over or does not want it. */
  "guests.closeSuggestion": {
    params: z.object({ link: linkId, suggestion: suggestionId }),
    result: z.object({}),
  },
};

export const guestEvents = { "guests.changed": { data: guestsSchema } };

/** What an app has to say where a link is made. */
export const guestHidingText =
  "Whaleshark hides the secrets it can recognise. That is a help and not a promise: look at what the session says before you share it.";
