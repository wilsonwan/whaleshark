const holderPolicy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";
const pagePolicy = `${holderPolicy}; base-uri 'none'; form-action 'none'`;
const startOf = (policy: string) =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">`;

const removed = "script, link, base, iframe, frame, object, embed, meta[http-equiv]";
const linkAttributes = ["href", "xlink:href"];
/** Text that a browser reads in another way than it was written settles within these. */
const mostReadings = 5;

function cleanTree(root: ParentNode) {
  for (const element of root.querySelectorAll(removed)) element.remove();
  for (const element of root.querySelectorAll("*")) {
    if (element instanceof HTMLTemplateElement) cleanTree(element.content);
    const isLink =
      /^(?:a|area)$/.test(element.localName) ||
      element.namespaceURI === "http://www.w3.org/1998/Math/MathML";
    if (isLink) cleanLink(element);
    const moved = element.getAttribute("attributeName")?.trim().toLowerCase();
    if (moved !== undefined && linkAttributes.includes(moved)) element.remove();
  }
  // A reader drops the first line end of these.
  for (const block of root.querySelectorAll("pre, textarea, listing"))
    if (block.firstChild instanceof Text && block.firstChild.data.startsWith("\n"))
      block.prepend("\n");
}

function cleanLink(link: Element) {
  for (const name of ["ping", "target", "download"]) link.removeAttribute(name);
  for (const name of linkAttributes) {
    const address = link.getAttribute(name)?.trim();
    if (address === undefined) continue;
    if (address.startsWith("#")) link.setAttribute(name, `about:srcdoc${address}`);
    else if (!address.startsWith("about:srcdoc#")) link.removeAttribute(name);
  }
}

/**
 * The page without what cannot work or would lead away from it. Links to its own parts are written
 * for a frame with `srcdoc`, whose address is `about:srcdoc`.
 */
export function cleanPage(html: string): string {
  let text = html.replace(/^\uFEFF/, "");
  for (let reading = 0; reading < mostReadings; reading++) {
    const page = new DOMParser().parseFromString(text, "text/html");
    cleanTree(page);
    const cleaned = page.documentElement.outerHTML;
    if (cleaned === text) break;
    text = cleaned;
  }
  return text;
}

const quoted = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

export function pageDocument(page: string): string {
  return startOf(pagePolicy) + page;
}

/**
 * The document for a frame with an empty `sandbox` that holds a page, which need not be clean, in
 * a second such frame. The policy of the outer one stops the inner one from going anywhere: without
 * it, the policy of the app would count, which lets frames show the app's own address. A frame with
 * `srcdoc` also obeys the policies of what it is in, so the outer one allows what the page may have.
 */
export function closedFrame(page: string): string {
  return `${startOf(holderPolicy)}<style>html,body{height:100%;margin:0;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0;background:white;color-scheme:light}</style><iframe sandbox="" aria-label="Page" srcdoc="${quoted(pageDocument(page))}"></iframe>`;
}
