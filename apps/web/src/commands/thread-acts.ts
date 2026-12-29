/** What the keys for the threads of a project do. */
export interface ThreadActs {
  /** Whether a thread is open beside the chat. */
  isBesideChat: () => boolean;
  /** Opens the thread before or after it in the list. */
  step: (step: 1 | -1) => void;
  /** Whether there is a thread that can be resolved or opened again. */
  hasTarget: () => boolean;
  isTargetResolved: () => boolean;
  toggleResolved: () => void;
}

let given: ThreadActs | undefined;

/** The folder of the projects uses the commands, so it hands over what they do with its threads. */
export function giveThreadActs(acts: ThreadActs) {
  given = acts;
}

export const threadActs = () => given;
