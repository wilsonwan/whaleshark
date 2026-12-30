import { plainText } from "../git";

/** Lets the text of an open file take the focus, with a name of its own beside the viewer's. */
export const readingArea = (path: string) => ({
  role: "region",
  "aria-label": `Contents of ${plainText(path)}`,
  tabIndex: 0,
});
