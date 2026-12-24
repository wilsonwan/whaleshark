import { act, render, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { ok, SourceProvider } from "../sessions";
import { createMockSource } from "../test/app";
import { fakeSignIn, signInFrom } from "../test/sign-in";
import { ExpiredSignIn } from "./ExpiredSignIn";
import { GitHubSignInHost } from "./Host";

const message = "GitHub is not signed in.";
const text = "GitHub needs you to sign in again on office.";

async function renderLine(expired: boolean) {
  const signIn = fakeSignIn();
  signIn.account.mockResolvedValueOnce(
    ok({ state: "signed-out", message, ...(expired && { expired }) }),
  );
  const source = createMockSource({ projects: [], sessions: [] }, { forgeSignIn: signIn });
  await act(async () => {
    render(
      <SourceProvider source={source}>
        <GitHubSignInHost>
          <ExpiredSignIn machine="local" name="office" />
        </GitHubSignInHost>
      </SourceProvider>,
    );
  });
  return signIn;
}

test("says that GitHub needs a new sign-in, until there is one", async () => {
  const signIn = await renderLine(true);
  const line = screen.getByText(text).parentElement!;
  await signInFrom(() => line, signIn);
  expect(signIn.account).toHaveBeenLastCalledWith(true);
  expect(screen.queryByText(text)).toBeNull();
});

test("says nothing where nobody was signed in to GitHub", async () => {
  await renderLine(false);
  expect(screen.queryByText(text)).toBeNull();
});
