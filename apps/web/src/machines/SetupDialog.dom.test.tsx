import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { SetupDialog } from "./SetupDialog";

test.each([true, false, undefined])(
  "Cancel gets focus and Escape closes the setup dialog with sharing %s",
  async (sshMultiplexing) => {
    const user = userEvent.setup();
    const close = vi.fn(),
      choose = vi.fn();
    render(
      <SetupDialog
        name="Box"
        sshMultiplexing={sshMultiplexing}
        action="update"
        local={false}
        exception={false}
        info={{ current: "1.0.0", version: "2.0.0" }}
        close={close}
        choose={choose}
      />,
    );
    const cancel = await screen.findByRole("button", { name: "Cancel" });
    await waitFor(() => expect(document.activeElement).toBe(cancel));
    await user.keyboard("{Escape}");
    expect(close).toHaveBeenCalledOnce();
    expect(choose).not.toHaveBeenCalled();
  },
);
