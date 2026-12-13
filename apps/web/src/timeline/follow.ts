/*
  Only the user's own scrolling stops following.
  Content that grows never does.
*/

/** Within this distance of the end, the user's scrolling starts following again. */
export const followDistance = 48;

export type FollowInput =
  | { kind: "grow" }
  /** The user began to scroll towards the start: with the wheel, the scrollbar, a touch or a key. */
  | { kind: "user-away" }
  /** The user scrolled: with the wheel, the scrollbar, a touch or a key. */
  | { kind: "user-scroll"; previousTop: number; top: number; distanceFromEnd: number }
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
      if (input.top < input.previousTop) return false;
      return following || input.distanceFromEnd <= followDistance;
  }
}

export function distanceFromEnd(scroller: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}) {
  return Math.max(0, scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
}
