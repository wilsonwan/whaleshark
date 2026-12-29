const cups = "x7KdQa2Ws3Ed4Rf5Tg6Yh7";
const other = "b9LmQa2Ws3Ed4Rf5Tg6Yh7";
const poem = "Tp3oQa2Ws3Ed4Rf5Tg6Yh7";
const named = (...titles: string[]) =>
  titles.map((title, at) => ({ id: `${at}abc${"0".repeat(18)}`, title }));
const one = [{ id: cups, title: "Cups page" }];
const two = [...one, { id: poem, title: "Tea poem" }];
const same = [...one, { id: other, title: "Cups page" }];

interface NameExample {
  says: string;
  threads: readonly { id: string; title: string }[];
  text: string;
  /** What is found, each with the ids of the threads that it fits. */
  finds: readonly { start: number; name: string; ids: readonly string[] }[];
}

const cupsAt = (start: number) => ({ start, name: "Cups page", ids: [cups] });
const only = (says: string, text: string, ...starts: number[]): NameExample => ({
  says,
  threads: one,
  text,
  finds: starts.map(cupsAt),
});
const title = (says: string, name: string, text: string, ...starts: number[]): NameExample => {
  const threads = named(name);
  return {
    says,
    threads,
    text,
    finds: starts.map((start) => ({ start, name, ids: [threads[0]!.id] })),
  };
};

/** What a text of the person names among the threads of its project, the same in every app. */
export const threadNameExamples: readonly NameExample[] = [
  only("the whole text", "@Cups page", 0),
  only("the start", "@Cups page say hi", 0),
  only("the end of the text", "Look at @Cups page", 8),
  only("the start of a line", "Hello\n@Cups page\nBye", 6),
  only("several places", "@Cups page and @Cups page", 0, 15),
  only("a no-break space before it", "Look at\u00a0@Cups page", 8),
  only("other letters", "@cups page"),
  only("half of a name", "@Cups pag"),
  only("no sign", "Cups page"),
  only("an address of mail", "me@Cups page"),
  only("a dash before the sign", "see-@Cups page"),
  only("a comma before the sign", "this,@Cups page"),
  only("brackets", "(@Cups page) [@Cups page]", 1, 14),
  only("quotation marks", "\"@Cups page\" '@Cups page' “@Cups page” «@Cups page»", 1, 14, 27, 40),
  only("a letter after it", "@Cups pages"),
  only("a digit after it", "@Cups page2"),
  only("a line below after it", "@Cups page_2"),
  only("a slash after it", "@Cups page/a"),
  only("a backslash after it", "@Cups page\\a"),
  only("a slash at the end", "@Cups page/"),
  only("an accent that belongs to the last letter", "@Cups page\u0301"),
  only("an apostrophe", "@Cups page's cup, @Cups page’s cup", 0, 18),
  only("the end of a sentence", "Is it @Cups page? No, @Cups page.", 6, 22),
  only("a full stop before a letter", "@Cups page.md"),
  only("a hyphen before a letter", "@Cups page-2"),
  only("a colon and a space", "@Cups page: blue", 0),
  only("an emoji after it", "@Cups page👍", 0),
  only("words in code", "Run `@Cups page` or @Cups page", 20),
  only("code between two backticks", "`` a ` @Cups page `` @Cups page", 21),
  only("one backtick alone", "It`s @Cups page", 5),
  only("code never goes over an empty line", "a ` b\n\n@Cups page ` c", 7),
  only("code over a line end", "`a\n@Cups page` b"),
  only("a fenced block", "```\n@Cups page\n```\n@Cups page", 19),
  only("a fenced block with a language", "```ts\n@Cups page\n```"),
  only("a fenced block of tildes", "~~~\n@Cups page\n```\n@Cups page\n~~~~\n@Cups page", 35),
  only("a fenced block without an end", "@Cups page\n```\n@Cups page", 0),
  only("a fenced block in a list", "- a\n  ```\n  @Cups page\n  ```\n  @Cups page", 31),
  only("a quote", "> @Cups page\n@Cups page", 13),
  only("a quote with spaces before it", "  > @Cups page"),
  only("a sign for more in a line", "a > @Cups page", 4),
  only("a line end of Windows", "```\r\n@Cups page\r\n```\r\n@Cups page\r\n", 22),
  {
    says: "two threads in their order",
    threads: two,
    text: "@Tea poem and @Cups page",
    finds: [{ start: 0, name: "Tea poem", ids: [poem] }, cupsAt(14)],
  },
  {
    says: "one title inside another",
    threads: named("Cups page", "Cups page footer", "Cups"),
    text: "@Cups page footer, @Cups page foot, @Cups pag",
    finds: [
      { start: 0, name: "Cups page footer", ids: [`1abc${"0".repeat(18)}`] },
      { start: 19, name: "Cups page", ids: [`0abc${"0".repeat(18)}`] },
      { start: 36, name: "Cups", ids: [`2abc${"0".repeat(18)}`] },
    ],
  },
  {
    says: "the id behind the only title",
    threads: one,
    text: "@Cups page (x7Kd) and @Cups page (b9Lm)",
    finds: [{ start: 0, name: "Cups page (x7Kd)", ids: [cups] }, cupsAt(22)],
  },
  {
    says: "equal titles",
    threads: same,
    text: "@Cups page (b9Lm) or @Cups page (x7Kd) or @Cups page",
    finds: [
      { start: 0, name: "Cups page (b9Lm)", ids: [other] },
      { start: 21, name: "Cups page (x7Kd)", ids: [cups] },
      { start: 42, name: "Cups page", ids: [cups, other] },
    ],
  },
  title("a name of a file", "README", "@README.md (@README)", 12),
  title("a name of a folder", "src", "@src/app.ts and @src's", 16),
  title("brackets in a title", "Cups [big] (red)", "@Cups [big] (red), @Cups [big]", 0),
  title("a quotation mark in a title", 'The "new" page', '@The "new" page is', 0),
  title("backticks in a title", "Fix `foo`", "@Fix `foo` and `@Fix `foo``", 0),
  title("the sign in a title", "@home", "@@home now", 0),
  title("a title that ends with a mark", "Done?", "@Done? Yes, @Done", 0),
  title("a title that ends with a slash", "src/", "@src/ and @src/a", 0),
  title("an emoji in a title", "🛒 Shop", "Look at @🛒 Shop.", 8),
  title("an emoji at the end", "Shop ❤", "@Shop ❤ @Shop ❤\ufe0f", 0),
  title("letters from right to left", "דף הכוסות", "ראה @דף הכוסות.", 4),
  title("letters that need two units", "𠮷野家", "@𠮷野家 @𠮷野家𠮷", 0),
];
