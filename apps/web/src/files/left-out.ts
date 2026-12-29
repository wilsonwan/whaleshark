const blank = "[ \\t\\n\\f\\r]";
const attribute = `[ \\t\\n\\f\\r/]*([^ \\t\\n\\f\\r/>][^ \\t\\n\\f\\r/>=]*)(?:${blank}*=${blank}*(?:"([^"]*)"|'([^']*)'|([^ \\t\\n\\f\\r>]*)))?`;
const elsewhere = /^[ \t\n\f\r]*(?!data:)[^ \t\n\f\r]/i;
const styleSheet = /(?:^|[ \t\n\f\r])stylesheet(?:[ \t\n\f\r]|$)/i;
const plainInside = /^(?:style|textarea|title|xmp)$/;

/**
 * Whether an HTML page has a script, or a style sheet, a picture or the like at another address.
 * The Android app decides it in the same way: `left-out-cases.json` holds both to it.
 */
export function hasPartsLeftOut(html: string): boolean {
  const opening = /<!--|<([a-z][^ \t\n\f\r/>]*)/gi;
  const attributes = new RegExp(attribute, "y");
  for (let found = opening.exec(html); found; found = opening.exec(html)) {
    const tag = found[1]?.toLowerCase();
    if (tag === undefined) {
      const end = html.indexOf("-->", found.index + 2);
      if (end < 0) return false;
      opening.lastIndex = end + 3;
      continue;
    }
    if (tag === "script") return true;
    let end = opening.lastIndex;
    attributes.lastIndex = end;
    for (let part = attributes.exec(html); part; part = attributes.exec(html)) {
      end = attributes.lastIndex;
      const name = part[1]!.toLowerCase();
      const value = part[2] ?? part[3] ?? part[4] ?? "";
      if (/^(?:src|srcset|poster)$/.test(name) && elsewhere.test(value)) return true;
      if (tag === "link" && name === "rel" && styleSheet.test(value)) return true;
    }
    opening.lastIndex = end;
    if (plainInside.test(tag)) {
      const closing = new RegExp(`</${tag}`, "gi");
      closing.lastIndex = end;
      if (!closing.test(html)) return false;
      opening.lastIndex = closing.lastIndex;
    }
  }
  return false;
}
