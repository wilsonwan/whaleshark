import type { InputEvent, KeyboardInputEvent, MouseInputEvent, WebContents } from "electron";

const pressLastsMs = 1000;

function isPress(input: InputEvent) {
  switch (input.type) {
    case "mouseUp":
      return (input as MouseInputEvent).button !== "right";
    case "gestureTap":
      return true;
    case "keyDown":
    case "rawKeyDown": {
      const { key } = input as KeyboardInputEvent & { key?: string };
      return key === "Enter" || key === " ";
    }
    default:
      return false;
  }
}

/**
  Never lets the page make a window. Gives `follow` the address when a person's press, not older than
  a second, asked for one; each press counts once. `forget` drops a press that is not yet used.
*/
export function newWindows(wc: WebContents, follow: (url: string) => void) {
  let pressed: number | undefined;
  const forget = () => {
    pressed = undefined;
  };
  // Electron calls the handler for every request and does not say whether a person made it.
  // Input events come only from real input, not from a click that a script makes.
  wc.on("input-event", (_event, input) => {
    if (isPress(input)) pressed = performance.now();
  });
  wc.setWindowOpenHandler(({ url, postBody }) => {
    const byPress = pressed !== undefined && performance.now() - pressed <= pressLastsMs;
    if (byPress) forget();
    if (byPress && !postBody) follow(url);
    return { action: "deny" };
  });
  return { forget };
}
