import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { TooltipProvider } from "../ui/Tooltip";
import { EndButton, type EndAction } from "./EndButton";

function show(first: EndAction) {
  const onPress = vi.fn<(kind: EndAction["kind"]) => void>();
  const tree = (action: EndAction) => (
    <TooltipProvider>
      <EndButton action={action} onPress={onPress} />
    </TooltipProvider>
  );
  const { rerender } = render(tree(first));
  return { onPress, become: (action: EndAction) => rerender(tree(action)) };
}

const button = () => screen.getByRole("button");

test("a press that is down counts for what was shown, which stays until it is let go", async () => {
  const { onPress, become } = show({ kind: "send" });
  fireEvent.pointerDown(button(), { button: 0 });
  become({ kind: "voice" });
  expect(button().getAttribute("aria-label")).toBe("Send");
  fireEvent.pointerUp(button());
  fireEvent.click(button(), { detail: 1 });
  expect(onPress).toHaveBeenCalledExactlyOnceWith("send");
  expect(button().getAttribute("aria-label")).toBe("Voice conversation");
});

test("a press let go elsewhere shows the new action again, and does nothing", async () => {
  const { onPress, become } = show({ kind: "stop", label: "Stop" });
  fireEvent.pointerDown(button(), { button: 0 });
  become({ kind: "voice" });
  fireEvent.pointerUp(document.body);
  await vi.waitFor(() => expect(button().getAttribute("aria-label")).toBe("Voice conversation"));
  expect(onPress).not.toHaveBeenCalled();
});

test("the second half of a double click does not start what the first turned the button into", async () => {
  const { onPress, become } = show({ kind: "send" });
  onPress.mockImplementation(() => become({ kind: "voice" }));
  await userEvent.dblClick(button());
  expect(onPress.mock.calls).toEqual([["send"], ["send"]]);
  onPress.mockImplementation(() => {});
  fireEvent.click(button());
  expect(onPress).toHaveBeenLastCalledWith("voice");
});
