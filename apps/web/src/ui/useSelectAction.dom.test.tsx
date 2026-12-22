import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, test } from "vite-plus/test";
import { Select as SearchSelect } from "./SearchSelect";
import { Select, type SelectProps } from "./Select";
import { useSelectAction } from "./useSelectAction";

interface SettingProps {
  Control: (props: SelectProps<string>) => ReactNode;
  action: () => Promise<void>;
}

function Setting({ Control, action }: SettingProps) {
  const { busy, wrapper, run } = useSelectAction();
  return (
    <>
      <button onClick={() => void run(action)}>Start</button>
      <div ref={wrapper}>
        <Control aria-label="Mode" items={[{ value: "a", label: "A" }]} value="a" disabled={busy} />
      </div>
    </>
  );
}

test.each([
  ["Select", Select],
  ["SearchSelect", SearchSelect],
])("a %s that lost focus while disabled gets it back when the action ends", async (_, Control) => {
  let finish = () => {};
  const action = new Promise<void>((resolve) => {
    finish = resolve;
  });
  render(<Setting Control={Control} action={() => action} />);
  const trigger = screen.getByRole("combobox", { name: "Mode" });
  trigger.focus();
  fireEvent.click(screen.getByRole("button", { name: "Start" }));
  expect(trigger).toHaveProperty("disabled", true);
  trigger.blur();
  expect(document.activeElement).toBe(document.body);
  await act(async () => finish());
  expect(trigger).toHaveProperty("disabled", false);
  expect(document.activeElement).toBe(trigger);
});
