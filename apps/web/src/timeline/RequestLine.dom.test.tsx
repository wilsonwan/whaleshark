import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vite-plus/test";
import type { RequestRecord } from "../requests/model";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { T0 } from "../test/sessions";
import type { RequestItem } from "./model";
import { RequestLine } from "./RequestLine";

const details = <T extends { id: string }>({ id: _id, ...rest }: T) => rest;

function item(record: RequestRecord): RequestItem {
  return { id: "r1", seq: 1, rev: 1, time: T0, kind: "request", request: "r1", ...record };
}

function line(record: RequestRecord) {
  const result = render(<RequestLine item={item(record)} />);
  const article = result.container.querySelector("article")!;
  const mark = article.querySelector("[data-mark]")!;
  return { ...result, article, mark };
}

const approval = details(approvalRequest());
const question = details(questionRequest());

describe("a request line", () => {
  test("open: a hand in the approval colour, the title, and Waiting for you in a badge", () => {
    const { article, mark } = line({ details: approval, outcome: "open" });
    expect(mark.getAttribute("data-mark")).toBe("open");
    expect(mark.getAttribute("class")).toContain("text-appr-badge-fg");
    expect(within(article).getAllByText("Run a command")).toBeTruthy();
    const badge = within(article).getByText("Waiting for you");
    expect(badge.closest(".uppercase")).not.toBeNull();
    expect(article.querySelector("button")).toBeNull();
  });

  test("an approval answered with a choice that allows: a check and the choice's label", () => {
    const { article, mark } = line({
      details: approval,
      outcome: "answered",
      choice: { label: "Approve for session", allows: true },
    });
    expect(mark.getAttribute("data-mark")).toBe("answered");
    expect(mark.getAttribute("class")).toContain("text-done");
    expect(article.querySelector("[data-end]")?.textContent).toBe("Approve for session");
  });

  test("an approval answered with a choice that denies shows no entry", () => {
    const { article, mark } = line({
      details: approval,
      outcome: "answered",
      choice: { label: "Deny", allows: false },
    });
    expect(mark.getAttribute("data-mark")).toBe("refused");
    expect(mark.getAttribute("class")).toContain("text-muted");
    expect(article.querySelector("[data-end]")?.textContent).toBe("Deny");
  });

  test.each([
    [{ details: details(secretRequest()), outcome: "answered" }, "answered", "Provided"],
    [
      { details: details(trustRequest()), outcome: "answered", trusted: true },
      "answered",
      "Trusted",
    ],
    [
      { details: details(trustRequest()), outcome: "answered", trusted: false },
      "answered",
      "Not trusted",
    ],
    [{ details: details(secretRequest()), outcome: "declined" }, "refused", "Declined"],
    [{ details: approval, outcome: "cancelled" }, "refused", "Cancelled"],
    [{ details: question, outcome: "dismissed" }, "refused", "Dismissed"],
    [{ details: question, outcome: "answered", answers: [] }, "answered", "Answered"],
  ] as Array<[RequestRecord, string, string]>)(
    "%# shows its mark and its end",
    (record, mark, end) => {
      const result = line(record);
      expect(result.mark.getAttribute("data-mark")).toBe(mark);
      expect(result.article.querySelector("[data-end]")?.textContent).toBe(end);
    },
  );

  test("an answered question opens to show each question and its answer", async () => {
    const user = userEvent.setup();
    line({
      details: question,
      outcome: "answered",
      answers: [
        { chosen: ["Loop"], written: null },
        { chosen: ["Tests", "Lint"], written: "and types" },
      ],
    });
    const button = screen.getByRole("button", { name: "The agent has questions, Answered" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const details = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect([...details.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
      "Which part first?",
      "Which checks?",
    ]);
    expect([...details.querySelectorAll("dd")].map((answer) => answer.textContent)).toEqual([
      "Loop",
      "Tests, Lint, and types",
    ]);
  });

  test("a dismissed question opens too; the other request lines do not", async () => {
    const user = userEvent.setup();
    const { unmount } = line({ details: question, outcome: "dismissed" });
    await user.click(screen.getByRole("button", { name: "The agent has questions, Dismissed" }));
    expect(screen.getAllByText("No answer")).toHaveLength(2);
    unmount();
    for (const record of [
      { details: question, outcome: "open" },
      { details: question, outcome: "cancelled" },
      { details: approval, outcome: "answered", choice: { label: "Deny", allows: false } },
    ] as RequestRecord[]) {
      const { article, unmount: done } = line(record);
      expect(article.querySelector("button")).toBeNull();
      done();
    }
  });
});
