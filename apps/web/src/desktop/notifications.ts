/** How a notice can be answered. The shell leaves out what the system cannot show. */
export interface Answerable {
  /** Names this notice in the answer. */
  token: string;
  buttons: readonly string[];
  /** The words in the field for a written answer, where the notice takes one. */
  reply?: string;
}

/** An answer given in a notice: the place of a button, or a written answer. */
export interface Given {
  token: string;
  button?: number;
  reply?: string;
}

export interface DesktopNotifications {
  supported(): Promise<boolean>;
  focused(): Promise<boolean>;
  onFocusChange(listener: (focused: boolean) => void): () => void;
  /** A delivery promise settles when the shell no longer holds that notification. */
  show(value: {
    key: string;
    title: string;
    body: string;
    silent: boolean;
    urgency: "normal" | "low";
    answer?: Answerable;
  }): Promise<void>;
  close(key: string): void;
  setBadge(count: number): Promise<boolean>;
  onClick(listener: (key: string) => void): () => void;
  onAnswer?(listener: (given: Given) => void): () => void;
}

function readGiven(value: unknown): Given | undefined {
  const { token, button, reply } = (value ?? {}) as Record<string, unknown>;
  if (typeof token !== "string") return;
  if (typeof reply === "string") return { token, reply };
  if (typeof button === "number") return { token, button };
}

export function readNotifications(value: unknown): DesktopNotifications | undefined {
  if (!value || typeof value !== "object") return;
  const raw = value as DesktopNotifications;
  const methods = [
    "supported",
    "focused",
    "onFocusChange",
    "show",
    "close",
    "setBadge",
    "onClick",
  ] as const;
  if (!methods.every((name) => typeof raw[name] === "function")) return;
  function send(call: () => void) {
    try {
      call();
    } catch {
      return;
    }
  }
  function subscribe(call: () => () => void) {
    try {
      const off = call();
      return () => send(off);
    } catch {
      return () => {};
    }
  }
  async function boolean(call: () => Promise<boolean>) {
    try {
      return (await call()) === true;
    } catch {
      return false;
    }
  }
  return {
    supported: () => boolean(() => raw.supported()),
    focused: () => boolean(() => raw.focused()),
    setBadge: (count) => boolean(() => raw.setBadge(count)),
    async show(item) {
      try {
        await raw.show(item);
      } catch {
        return;
      }
    },
    close: (key) => send(() => raw.close(key)),
    onFocusChange: (listener) =>
      subscribe(() => raw.onFocusChange((focus) => listener(focus === true))),
    onClick: (listener) =>
      subscribe(() =>
        raw.onClick((key) => {
          if (typeof key === "string") listener(key);
        }),
      ),
    ...(typeof raw.onAnswer === "function" && {
      onAnswer: (listener: (given: Given) => void) =>
        subscribe(() =>
          raw.onAnswer!((value) => {
            const given = readGiven(value);
            if (given) listener(given);
          }),
        ),
    }),
  };
}
