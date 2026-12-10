/*
  Whether the timeline follows its end. Only the user's own scrolling stops following.
  Content that grows never does.
*/

/** Within this distance of the end, the user's scrolling starts following again. */
export const followDistance = 48;

export type FollowInput =
  /** The content grew or changed size. */
  | { kind: "grow" }
  /** The user began to scroll towards the start: with the wheel, the scrollbar, a touch or a key. */
  | { kind: "user-away" }
  /** The user scrolled: with the wheel, the scrollbar, a touch or a key. */
  | { kind: "user-scroll"; previousTop: number; top: number; distanceFromEnd: number }
  /** The user asked to jump to the latest item. */
  | { kind: "jump" };

export function nextFollowing(following: boolean, input: FollowInput): boolean {
  switch (input.kind) {
    case "grow":
      return following;
    case "jump":
      return true;
    case "user-away":
      return false;
    case "user-scroll":
      // Scrolling towards the start moves away from the end, and stops following.
      if (input.top < input.previousTop) return false;
      return following || input.distanceFromEnd <= followDistance;
  }
}

/** The distance from what is shown to the end of the content. */
export function distanceFromEnd(scroller: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}) {
  return Math.max(0, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
}
