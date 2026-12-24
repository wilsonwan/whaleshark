import type { WayEnd } from "./run.ts";
import type { WhyShut } from "./wire.ts";

/** Everything that a person reads of the way in from outside. None of it is Tailscale's own text. */
export const texts = {
  fetching: "Fetching the program that lets guests in from outside. It has about 7 MB.",
  notFetched:
    "The program that lets guests in from outside could not be fetched. Check the internet connection of this computer.",
  starting: "Starting.",
  connecting: "Connecting to Tailscale.",
  asking: "Asking Tailscale for a link to sign in with.",
  signIn:
    "Sign in to Tailscale on this page. It adds a device named whaleshark-guests to your network. The computer's own Tailscale, if it has one, is not touched.",
  approval: "Your network asks for new devices to be approved. Approve whaleshark-guests there.",
  confirm:
    "Links will have this name. Once it gets a certificate, the name stands in public lists for good. Go on only if anyone may read it.",
  otherName:
    "The name of this device in Tailscale is another one now, so the links to the old one ended. Links will have this name. Once it gets a certificate, the name stands in public lists for good.",
  otherNameAsked: "The name is another one by now. Look at it again.",
  opening: "Opening.",
  certificate: "Asking for the certificate of the name. That can take a few minutes.",
  slowCertificate:
    "The certificate of the name does not come yet. It is asked for again by itself. Look whether HTTPS certificates are on in your network.",
  checking: "Checking that guests reach the right page.",
  ready: "It opens when you make a link, and closes an hour after the last one ended.",
  noPage: "The page for guests does not work now, so nobody is let in. It goes on by itself.",
  signedOut:
    "This computer is not signed in to Tailscale any more, so nobody outside is let in. Sign in again to go on.",
  copied:
    "This computer's folder came from elsewhere, so the sign-in to Tailscale in it was forgotten.",
  leaving: "Signing out of Tailscale.",
  left: "This computer signed out of Tailscale. The device may still stand in the list of your network, where you can remove it.",
  notLeft:
    "The sign-in was removed from this computer, but Tailscale could not be told. Remove the device whaleshark-guests from the list of your network.",
  again: "The way in from outside stopped working. It starts again in a moment.",
  notRight:
    "The check of the way in from outside failed, so it was closed. It is tried again in a moment.",
  tooOften: "The way in from outside stopped working too often. Look again to try once more.",
  unreachable: "The links do not work from outside yet. That can take up to 10 minutes.",
  crowd:
    "Many strangers are trying to get in. They see nothing of your sessions. You can close the way in from outside at any time.",
  wrongClock:
    "The clock of this computer shows a time before the program that lets guests in was built, so it is closed for anyone. Set the clock right, or let in only the people in your network.",
  oldForNetwork:
    "The program that lets guests in is older than 90 days. Update Whaleshark to get its repairs.",
} as const;

export const soonOld = (days: number) =>
  `Links for anyone close in ${days === 1 ? "a day" : `${days} days`}, because the program that lets guests in is almost 90 days old. Update Whaleshark to keep them open.`;
export const soonSignedOut = (days: number) =>
  `The sign-in to Tailscale ends in ${days === 1 ? "a day" : `${days} days`}. Sign in again then, or switch off the end of its key in your network.`;

/** What a person has to do before it can open. */
export const shutSteps: Readonly<Partial<Record<WhyShut, string>>> = {
  https: "Switch on HTTPS certificates for your network on this page. It goes on by itself then.",
  funnel:
    "Allow Funnel for whaleshark-guests on this page. Funnel is what lets people outside of your network in. It goes on by itself then.",
  port: "The rules of your network allow none of the ports that Funnel needs. Allow port 443 there. It goes on by itself then.",
};
export const shutStops: Readonly<Partial<Record<WhyShut, string>>> = {
  old: "The program that lets guests in is older than 90 days and may lack repairs, so it is closed for anyone. Update Whaleshark, or let in only the people in your network.",
  serves:
    "Something else changed what whaleshark-guests serves, so it was closed. Look again to open it once more.",
};

/** The ends after which another start would give the same. */
export const lastEnds: Readonly<Partial<Record<WayEnd, string>>> = {
  unproven:
    "The program that lets guests in could reach things on this computer that it must not, so it was ended.",
  cage: "The Linux of this computer cannot keep the program that lets guests in away from everything else, so it is not started. It needs Linux 6.7 or newer with Landlock.",
  folder:
    "The folder of the program that lets guests in cannot be used. It lies in the data folder of Whaleshark.",
};
export const takenText =
  "Another server on this computer lets guests in with the same data folder. End it first.";
