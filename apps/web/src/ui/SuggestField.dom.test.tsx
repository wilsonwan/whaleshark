import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vite-plus/test";
import { SuggestField, SuggestList } from "./SuggestField";

const press = (element: Element) =>
  act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    fireEvent.click(element);
  });

test("a field takes a known value and any other text", async () => {
  function Sample() {
    const [value, setValue] = useState("");
    return (
      <SuggestField
        aria-label="Author"
        suggestions={["ada", "bo"]}
        value={value}
        onValueChange={setValue}
      />
    );
  }
  render(<Sample />);
  const field = screen.getByRole<HTMLInputElement>("combobox", { name: "Author" });
  await press(field);
  await press(await screen.findByRole("option", { name: "bo" }));
  expect(field.value).toBe("bo");
  await act(async () => fireEvent.change(field, { target: { value: "someone else" } }));
  expect(field.value).toBe("someone else");
});

test("a field hides nothing beside it while it has nothing to offer", async () => {
  function Sample() {
    const [value, setValue] = useState("");
    return (
      <>
        <SuggestField
          aria-label="Author"
          suggestions={["ada"]}
          value={value}
          onValueChange={setValue}
        />
        <button type="button">Next</button>
      </>
    );
  }
  render(<Sample />);
  const field = screen.getByRole<HTMLInputElement>("combobox", { name: "Author" });
  await press(field);
  expect(await screen.findByRole("option", { name: "ada" })).toBeTruthy();
  await act(async () => fireEvent.change(field, { target: { value: "someone else" } }));
  expect(field.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
});

test("a list adds what is chosen, typed or left, once each, and Backspace takes the last away", async () => {
  function Sample() {
    const [values, setValues] = useState<string[]>([]);
    return (
      <>
        <SuggestList
          aria-label="Labels"
          suggestions={["bug", "speed"]}
          values={values}
          onValuesChange={setValues}
          max={3}
        />
        <output>{values.join(",")}</output>
      </>
    );
  }
  render(<Sample />);
  const field = screen.getByRole<HTMLInputElement>("combobox", { name: "Labels" });
  const chosen = () => screen.getByRole("status").textContent;
  const type = (value: string) => act(async () => fireEvent.change(field, { target: { value } }));
  await press(field);
  await press(await screen.findByRole("option", { name: "speed" }));
  expect(chosen()).toBe("speed");
  await type("speed");
  await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
  expect(chosen()).toBe("speed");
  await type("my label");
  await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
  await type("left");
  await act(async () => fireEvent.blur(field));
  expect(chosen()).toBe("speed,my label,left");
  expect(field.disabled).toBe(true);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove speed" })));
  await act(async () => fireEvent.keyDown(field, { key: "Backspace" }));
  expect(chosen()).toBe("my label");
});
