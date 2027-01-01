const bodyAt = (node: Node) =>
  (node instanceof Element ? node : node.parentElement)?.closest("[data-quote-body]") ?? null;

/**
  A press on a word three times also selects the start of what comes next, so a selection may end
  outside the message as long as it holds no words there.
*/
export function selectionBody(range: Range) {
  const body = bodyAt(range.startContainer);
  if (!body || body.contains(range.endContainer)) return body;
  const rest = range.cloneRange();
  rest.setStartAfter(body);
  if (!rest.toString().trim()) return body;
  const message = body.parentElement?.closest("[data-quote-body]");
  return message?.contains(range.endContainer) ? message : null;
}
