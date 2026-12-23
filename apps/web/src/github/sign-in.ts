import type { ForgeSignInChange } from "@whaleshark/protocol";
import type { SessionSource } from "../sessions";

export type Progress =
  | { state: "choosing" }
  | { state: "starting" }
  | ForgeSignInChange
  | { state: "lost" };

export interface SignIn {
  /** Ends the sign-in on the server too, unless it is over. Nothing is shown any more. */
  leave: () => void;
}

const connectionOf = (source: SessionSource) => {
  const status = source.getConnection();
  return status.source === "server" && status.state.state === "connected"
    ? status.state.connection
    : null;
};

/** Signs in to GitHub on the source's computer. Null where its server cannot do that. */
export function startSignIn(
  source: SessionSource,
  git: boolean,
  show: (progress: Progress) => void,
): SignIn | null {
  const offered = source.forgeSignIn();
  if (!offered) return null;
  const connection = connectionOf(source);
  const early: { run: string; change: ForgeSignInChange }[] = [];
  let run: string | undefined;
  let over = false;
  function end() {
    over = true;
    stopEvents();
    stopConnection();
  }
  function take(change: ForgeSignInChange) {
    if (over) return;
    if (change.state !== "waiting" && change.state !== "getting-tool") end();
    show(change);
  }
  const stopEvents = offered.subscribe((event) => {
    if (run === undefined) early.push(event);
    else if (event.run === run) take(event.change);
  });
  const stopConnection = source.subscribeConnection(() => {
    if (over || connectionOf(source) === connection) return;
    end();
    show({ state: "lost" });
  });
  show({ state: "starting" });
  void offered.start({ forge: "github", git }).then((reply) => {
    if (over) {
      if (reply.ok) void offered.stop({ run: reply.value });
    } else if (!reply.ok) take({ state: "failed", message: reply.failure.message });
    else {
      run = reply.value;
      for (const event of early) if (event.run === run) take(event.change);
    }
  });
  return {
    leave() {
      if (over) return;
      end();
      if (run !== undefined) void offered.stop({ run });
    },
  };
}
