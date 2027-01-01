import { expect, test } from "vite-plus/test";
import { boundedAnswer, checkRevision, checkFinalRevision } from "./revision.ts";

function check(text: string, answer: string, ...terms: string[]) {
  const bounded = boundedAnswer(answer);
  return bounded === undefined
    ? "too_long"
    : checkRevision(
        text,
        terms.map((term) => ({ term })),
        bounded,
      );
}

test("a wrapper around a complete answer is optional and never strips the speaker's marks", () => {
  for (const [a, b] of [
    ['"', '"'],
    ["'", "'"],
    ["“", "”"],
    ["‘", "’"],
    ["`", "`"],
    ["```\n", "\n```"],
    ["```text\r\n", "\r\n```"],
  ]) {
    expect(check("a b", "  " + a + "a\t b" + b + "  ")).toBe("unchanged");
    expect(check("pie test", a + "pytest" + b, "pytest")).toEqual({ revised: "pytest" });
  }
  expect(check('"pie test"', '"pytest"', "pytest")).toEqual({ revised: '"pytest"' });
  expect(check('"pie test"', '""pytest""', "pytest")).toEqual({ revised: '"pytest"' });
  expect(check("pie test", "\"'pytest'\"", "pytest")).toBe("not_a_term");
  expect(check("pie test", "  \t ")).toBe("empty");
  for (const bad of ["\ud800", "\udfff", "\u0000", "\f", "\u009f", "\u007f"])
    expect(check("hello", bad + "hello")).toBe("invalid");
  for (const br of ["\r", "\n", "\r\n", "\u2028", "\u2029"])
    expect(check("a b", "a" + br + "b")).toBe("reply");
});

test("overflow never validates a prefix, even if the rest would trim away", () => {
  const piece = "🐋".repeat(4000);
  expect(check(piece, piece + " ".repeat(4000))).toBe("unchanged");
  expect(check(piece, piece + " ".repeat(4001))).toBe("too_long");
  expect(check(piece, piece + "a")).toBe("too_long");
  expect(check(piece, piece + "\u0000".repeat(4001))).toBe("too_long");
  const start = "🐋".repeat(3998);
  expect(check(start + "a", start + "Ab", "Ab")).toEqual({ revised: start + "Ab" });
  expect(check(start + "a", start + "Abc", "Abc")).toBe("too_long");
});

test("new reply openers and questions are rejected before alignment", () => {
  for (const opener of [
    "sure",
    "certainly",
    "of course",
    "okay",
    "ok,",
    "here is",
    "here's",
    "here are",
    "I've",
    "I have",
    "I'll",
    "I can",
    "corrected",
    "the corrected",
    "as requested",
    "note:",
  ]) {
    const answer = opener.toUpperCase() + " pytest";
    expect(check("pie test", answer, "pytest")).toBe("reply");
    expect(check(opener + " pie test", opener + " pytest", "pytest")).toEqual({
      revised: opener + " pytest",
    });
  }
  expect(check("pie test", "pytest?", "pytest")).toBe("reply");
  expect(check("pie test?", "pytest?", "pytest")).toEqual({ revised: "pytest?" });
});

test("every number word and negation is protected on either side, including joined components", () => {
  const numbers =
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion trillion first second third fourth fifth sixth seventh eighth ninth tenth half dozen 0 ４ ٢ 𝟜 api9".split(
      " ",
    );
  const negations =
    "not no never none nothing nobody nowhere neither nor without cannot isn't don't wouldn't".split(
      " ",
    );
  for (const [words, reason] of [
    [numbers, "number"],
    [negations, "negation"],
  ] as const) {
    for (const word of words) {
      for (const value of [
        word.toUpperCase(),
        "abc-" + word,
        word + "/abc",
        "abc_" + word + ".xyz",
      ]) {
        expect(check(value, "safe", "safe")).toBe(reason);
        expect(check("safe", value, value)).toBe(reason);
      }
    }
  }
  expect(check("we can’t go", "we won’t go", "won")).toBe("negation");
  expect(check("we can’t go", "we can’d go", "d")).toBe("negation");
  expect(check("we can’d go", "we can’t go", "t")).toBe("negation");
  expect(check("two point five", "two dot five", "dot")).toBe("number");
  expect(check("1 dot 𝟜", "1 point 𝟜", "point")).toBe("number");
  expect(check("point here", "Point here", "Point")).toEqual({ revised: "Point here" });
  expect(check("do not use pie test", "do not use pytest", "pytest")).toEqual({
    revised: "do not use pytest",
  });
});

test("every differing span must be one exact term and all spacing and punctuation must survive", () => {
  expect(check("a b c d", "Term", "Term")).toEqual({ revised: "Term" });
  expect(check("a b c d e", "Term", "Term")).toBe("adds_words");
  expect(check("a", "Base UI", "Base UI")).toBe("adds_words");
  expect(check("a", "a b", "b")).toBe("adds_words");
  expect(check("foo", "foo!")).toBe("adds_words");
  expect(check("- foo", "x-y", "x-y")).toBe("not_a_term");
  expect(check("x-y", "- foo", "- foo")).toBe("not_a_term");
  expect(check("a.", "a")).toBe("removes_words");
  expect(check("do not go", "do go")).toBe("removes_words");
  expect(check("a, pie test", "a,pytest", "pytest")).toBe("not_a_term");
  expect(check("a, b", "a , b")).toBe("not_a_term");
  expect(check("a, b", "c. b", "c.")).toBe("not_a_term");
  expect(check("foo-bar", "foo.bar", "foo.bar")).toBe("not_a_term");
  expect(check("foo-bar baz", "Foo bar-baz", "Foo bar-baz")).toBe("not_a_term");
  expect(check("foo-bar", "Foo-bar", "Foo-bar")).toEqual({ revised: "Foo-bar" });
  expect(check("well shark fix", "Whaleshark fixes", "Whaleshark")).toBe("not_a_term");
  expect(
    check("fix well shark and pie test", "fix Whaleshark and pytest", "Whaleshark", "pytest"),
  ).toEqual({ revised: "fix Whaleshark and pytest" });
  expect(
    check("fix well shark and pie test", "fix Whaleshark and Pytest", "Whaleshark", "pytest"),
  ).toBe("not_a_term");
  expect(check("base youeye", "Base UI", "Base UI")).toEqual({ revised: "Base UI" });
  expect(check("Base UI", "Bass UI", "Base UI", "Bass UI", "Bass")).toBe("not_a_term");
  expect(check("Use pytest", "Use PyTest", "pytest", "PyTest")).toBe("not_a_term");
  expect(check("a b c", "a b C", "a b", "b c", "C")).toBe("not_a_term");
  const entries = [{ term: "Whaleshark", heardAs: ["well shark"] }];
  expect(checkRevision("wild sharky", entries, "well shark")).toBe("not_a_term");
  expect(check("a b a b", "a X a Y", "X", "Y")).toEqual({ revised: "a X a Y" });
  expect(check("🐋".repeat(4000), "🐬".repeat(4000))).toBe("not_a_term");
});

test("final revisions require a spoken replacement and keep unrelated wording and preferred case", () => {
  for (const [spoken, answer] of [
    ["order four no six", "Order six."],
    ["do not send, no I mean send", "Send."],
    ["go to the harbor, make that station", "Go to the station."],
    ["preserve Minke", "Preserve Minke."],
  ]) {
    expect(checkFinalRevision(spoken, [{ term: "Minke" }], answer)).toEqual({ revised: answer });
  }
  for (const [spoken, answer] of [
    ["don't send four", "Send four."],
    ["deliver 1,200", "Deliver 1 200."],
    ["send four, sorry, tomorrow", "Send tomorrow."],
    ["do not send four, no I mean six", "Do send six."],
    ["Leave this. Ship today, I mean tomorrow", "Ship tomorrow."],
    ["Use Minke", "Use minke."],
    ["Help me", "Sure, I can help."],
    ["Wait. No refunds", "Refunds."],
    ["go home", "Go to the station."],
  ])
    expect(typeof checkFinalRevision(spoken, [{ term: "Minke" }], answer)).toBe("string");
});

test.each([
  ["Deploy it to cooper netties today", "Deploy it to Kubernetes today."],
  [
    "Deploy it to cooper netties on Monday, no, I mean Tuesday",
    "Deploy it to Kubernetes on Tuesday",
  ],
  [
    "Order four folders, no, I mean six folders. Send them Monday, no, I mean Tuesday.",
    "Order six folders. Send them Tuesday.",
  ],
  ["send four try again six to cooper netties", "Send six to Kubernetes."],
])("final clean-up combines safe changes in %s", (spoken, revised) => {
  expect(checkFinalRevision(spoken, [{ term: "Kubernetes" }], revised, "try again")).toEqual({
    revised,
  });
});

test.each([
  ["Send it to Priya, no, I mean Marcus.", "Priya", "Send it to Marcus."],
  ["Ask Priya first, no, I mean Marcus first.", "Priya", "Ask Marcus first."],
  [
    "Review the budget for next quarter, no, I mean forecast.",
    "budget for next quarter",
    "Review the forecast.",
  ],
  ["Deploy it to Kubernetes, no, I mean Docker.", "Kubernetes", "Deploy it to Docker."],
])("a spoken correction can supersede a listed term in %s", (spoken, term, revised) => {
  expect(checkFinalRevision(spoken, [{ term }], revised)).toEqual({ revised });
});

test.each([
  ["Meet at", "3:30", "4:30", "4:35"],
  ["Meet at", "3 p.m.", "4 p.m.", "4 a.m."],
  ["Meet at", "9 a.m.", "10 a.m.", "10"],
  ["Meet at", "3:30pm", "4:30pm", "4:30"],
  ["Meet at", "9:30AM", "10:30AM", "10:30PM"],
  ["Meet at", "3:30p.m.", "4:30p.m.", "4:30a.m."],
  ["Pay", "$30", "$40", "40"],
  ["Pay", "$3k", "$4k", "$4"],
  ["Give", "20%", "30%", "30"],
  ["Pay", "1,200", "1,300", "1,200"],
  ["Pay", "€1,200.50", "€1,300.50", "€1,300.05"],
])("a correction from %s %s keeps the entire spoken value", (prefix, old, next, wrong) => {
  const sentence = (value: string) => `${prefix} ${value}` + (value.endsWith(".") ? "" : ".");
  const spoken = sentence(`${old}, no, I mean ${next}`);
  const revised = sentence(next);
  expect(checkFinalRevision(spoken, [], revised)).toEqual({ revised });
  expect(typeof checkRevision(spoken, [], revised)).toBe("string");
  expect(typeof checkFinalRevision(spoken, [], sentence(wrong))).toBe("string");
  expect(typeof checkFinalRevision(sentence(old), [], revised)).toBe("string");
});

test.each([
  ["Call", "Dr. Smith", "Dr. Jones"],
  ["Book a flight to", "New York", "San Francisco"],
  ["Send it to", "Priya Patel", "Marcus Jones"],
  ["Meet", "next Tuesday", "this Friday"],
  ["Use", "Visual Studio Code", "Docker"],
  ["Visit", "New York City Hall", "City Hall West"],
])("a whole phrase can replace %s %s with or without a word list", (prefix, old, next) => {
  const spoken = `${prefix} ${old}, no, I mean ${next}.`;
  const revised = `${prefix} ${next}.`;
  for (const entries of [[], [{ term: old }]]) {
    expect(checkFinalRevision(spoken, entries, revised)).toEqual({ revised });
    expect(typeof checkFinalRevision(`${prefix} ${old}.`, entries, revised)).toBe("string");
  }
});

test("a restatement can change both a listed recipient and an amount", () => {
  const spoken = "Send Priya four folders, no, I mean send Marcus six folders.";
  const revised = "Send Marcus six folders.";
  for (const entries of [[], [{ term: "Priya" }]]) {
    expect(checkFinalRevision(spoken, entries, revised)).toEqual({ revised });
    for (const wrong of [
      "Send six folders.",
      "Send Marcus four folders.",
      "Send Alex six folders.",
    ])
      expect(typeof checkFinalRevision(spoken, entries, wrong)).toBe("string");
  }
});

test.each([
  ["Keep this. Call Dr. Smith, no, I mean Dr. Jones.", "Call Dr. Jones."],
  ["Keep this. New York, no, I mean San Francisco.", "San Francisco."],
  ["Send Priya four folders, no, I mean six folders tomorrow.", "Send six folders tomorrow."],
  ["Send Priya four folders, no, I mean send six folders tomorrow.", "Send six folders tomorrow."],
  ["Send Priya four folders, no, I mean six folders. Wait.", "Send six folders. Wait."],
  ["Send Priya four folders, no, I mean folders. Six more.", "Send Priya folders. Six more."],
])("a correction cannot borrow words from elsewhere in %s", (spoken, answer) => {
  for (const entries of [[], [{ term: "Priya" }]]) {
    expect(typeof checkFinalRevision(spoken, entries, answer)).toBe("string");
  }
});

test.each(["no,", "sorry,", "try again"])("a short phrase can follow the cue %s", (cue) => {
  const spoken = `Meet next Tuesday, ${cue} this Friday.`;
  const revised = "Meet this Friday.";
  expect(checkFinalRevision(spoken, [], revised, "try again")).toEqual({ revised });
});

test.each([
  ["Alice said no, Bob said yes.", "Bob said yes."],
  ["The first option is no, the second option is yes.", "The second option is yes."],
  ["Tell her no, tell him yes.", "Tell him yes."],
  ["If the test says no, stop the deploy.", "If stop the deploy."],
  ["One no, two yes.", "Two yes."],
  ["Bring four cups, call Alice, no, I mean six.", "Bring six cups, call Alice."],
  ["They actually need help.", "Need help."],
  ["We should wait no longer.", "We longer."],
  ["Please, wait no longer.", "Longer."],
  ["The button is red. Change that to blue.", "The button is blue."],
  ["The timeout is 30 seconds. Make that 60 seconds.", "The timeout is 60 seconds."],
  ["The title says Welcome. Change that to Hello.", "The title says Hello."],
  ["The retry count is 3. Change that to 5.", "The retry count is 5."],
  ["The call is at 3 p.m. change that to 4 p.m.", "The call is at 4 p.m."],
  ["The label says no. Make that yes.", "The label says yes."],
  ["There was no wait, everyone got in.", "There was everyone got in."],
  ["Please wait, Bob.", "Bob."],
  ["Meet at 3 p.m. Call Alice, no, I mean 4 p.m.", "Meet at 4 p.m. Call Alice."],
])("an ordinary statement cannot be shortened at a possible cue in %s", (spoken, answer) => {
  expect(typeof checkFinalRevision(spoken, [], answer)).toBe("string");
});

test.each([
  ["Send it to Alice, actually Bob.", "Send it to Bob."],
  ["Send it to Alice, wait, no, Bob.", "Send it to Bob."],
  ["Send it to John, um, no, I mean Jane.", "Send it to Jane."],
  ["Send it to Alice, no wait, Bob.", "Send it to Bob."],
  ["Send it to Alice, wait, Bob.", "Send it to Bob."],
  ["Send it to Alice, I meant Bob.", "Send it to Bob."],
  ["Send it to Alice, no, actually Bob.", "Send it to Bob."],
  ["Send it to Alice, oh sorry, I mean Bob.", "Send it to Bob."],
  ["Order four blue folders, no, I mean six.", "Order six blue folders."],
  ["Order four folders, no, I mean six, and call Bob.", "Order six folders, and call Bob."],
  ["Order four folders, no, I mean six for Bob.", "Order six folders for Bob."],
  ["Meet at 3 p.m. tomorrow, no, I mean 4 p.m.", "Meet at 4 p.m. tomorrow."],
  ["Order twenty four folders, no, I mean thirty six.", "Order thirty six folders."],
  ["Order twenty four folders, make that six for Bob.", "Order six folders for Bob."],
  ["Order four folders, change that to thirty six.", "Order thirty six folders."],
  [
    "Keep this. Order four blue folders, make that six. Call Alice, actually Bob.",
    "Keep this. Order six blue folders. Call Bob.",
  ],
])("final clean-up follows a short spoken correction in %s", (spoken, revised) => {
  expect(checkFinalRevision(spoken, [], revised)).toEqual({ revised });
});

test("a short correction keeps the whole new quantity, description and next instruction", () => {
  const spoken = "Order twenty four blue folders, no, I mean thirty six, and call Bob.";
  const revised = "Order thirty six blue folders, and call Bob.";
  expect(checkFinalRevision(spoken, [], revised)).toEqual({ revised });
  for (const wrong of [
    "Order twenty six blue folders, and call Bob.",
    "Order thirty blue folders, and call Bob.",
    "Order thirty six, and call Bob.",
    "Order thirty six blue folders.",
  ])
    expect(typeof checkFinalRevision(spoken, [], wrong)).toBe("string");
});

test("a correction followed by a recipient must keep the item and its new count", () => {
  const spoken = "Order four folders, no, I mean six for Bob.";
  for (const wrong of ["Order six for Bob.", "Order four six for Bob.", "Order six folders."])
    expect(typeof checkFinalRevision(spoken, [], wrong)).toBe("string");
});

test("an explicitly chosen correction phrase works without punctuation", () => {
  const revised = "Call Jane.";
  expect(checkFinalRevision("Call John actually Jane", [], revised, "actually")).toEqual({
    revised,
  });
});

test("a quantity on its own changes only the preceding amount", () => {
  const spoken = "Send Priya four blue folders, no, I mean six.";
  const entries = [{ term: "Priya" }];
  const revised = "Send Priya six blue folders.";
  expect(checkFinalRevision(spoken, entries, revised)).toEqual({ revised });
  for (const answer of [
    "Send Priya six.",
    "Send six blue folders.",
    "Send Priya six red folders.",
    "Send Priya seven blue folders.",
    "Send Priya four blue six.",
  ]) {
    expect(typeof checkFinalRevision(spoken, entries, answer)).toBe("string");
  }
});

test("correcting a quantity keeps the recipient and other amounts", () => {
  const spoken = "At 3:30 send Priya four folders, no, I mean six folders.";
  const entries = [{ term: "Priya" }];
  const revised = "At 3:30 send Priya six folders.";
  expect(checkFinalRevision(spoken, entries, revised)).toEqual({ revised });
  for (const answer of [
    "At 3:30 send six folders.",
    "At 3:30 send priya six folders.",
    "At 4:30 send Priya six folders.",
  ]) {
    expect(typeof checkFinalRevision(spoken, entries, answer)).toBe("string");
  }
});

test("one valid correction cannot excuse an unrelated change", () => {
  const spoken =
    "Keep Minke. Do not send four, no I mean six to cooper netties on Monday, no I mean Tuesday.";
  const entries = [{ term: "Minke" }, { term: "Kubernetes" }];
  const revised = "Keep Minke. Do not send six to Kubernetes on Tuesday.";
  expect(checkFinalRevision(spoken, entries, revised)).toEqual({ revised });
  for (const answer of [
    "Keep Minke. Do send six to Kubernetes on Tuesday.",
    "Keep Minke. Do not send seven to Kubernetes on Tuesday.",
    "Keep minke. Do not send six to Kubernetes on Tuesday.",
    "Keep Minke. Do not send six to Kubernetes on Wednesday.",
    "Keep Minke. Do not send six to Kubernetes on Tuesday. Done!",
  ]) {
    expect(typeof checkFinalRevision(spoken, entries, answer)).toBe("string");
  }
});
