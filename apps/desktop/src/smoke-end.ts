import type { App } from "electron";
import { noteEnd } from "./smoke-timing";

/** Writes down whatever can end the app during a check, and ends it after an error nobody caught. */
export function watchEnd(
  app: Pick<App, "on" | "exit">,
  events: Pick<NodeJS.Process, "on">,
  profile: string,
) {
  const note = (text: string) => noteEnd(profile, text);
  app.on("render-process-gone", (_event, _contents, { reason, exitCode }) =>
    note(`A page process was lost: ${reason}, exit code ${exitCode}`),
  );
  app.on("child-process-gone", (_event, { type, name, reason, exitCode }) =>
    note(`A helper process was lost: ${name ?? type}, ${reason}, exit code ${exitCode}`),
  );
  app.on("before-quit", () => note("The app was asked to quit"));
  app.on("quit", (_event, code) => note(`The app quit with exit code ${code}`));
  events.on("exit", (code) => note(`The app's process ended itself with exit code ${code}`));
  events.on("uncaughtException", (error) => {
    console.error("Uncaught error", error);
    note(`Uncaught error: ${String(error)}`);
    app.exit(1);
  });
  events.on("unhandledRejection", (error) => {
    console.error("Unhandled rejection", error);
    note(`Unhandled rejection: ${String(error)}`);
  });
}
