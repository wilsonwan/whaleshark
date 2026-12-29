import type { ParsedParams, PhoneByHand } from "@whaleshark/protocol";
import type { Transfers } from "../connection.ts";
import { phoneName, unnamedPhone } from "./phone-name.ts";

/** The remote devices that got in without a line that Whaleshark wrote. */
export class PhonesByHand {
  #connected = new Map<Transfers, PhoneByHand>();
  #lastId = 0;
  #followers = new Set<() => void>();

  connected(connection: Transfers): void {
    this.#connected.set(connection, { id: ++this.#lastId, name: unnamedPhone });
    this.#changed();
  }

  introduced(connection: Transfers, { name, key, device }: ParsedParams<"phones.introduce">): void {
    const phone = this.#connected.get(connection);
    if (!phone && device !== "computer") return;
    this.#connected.set(connection, {
      id: phone?.id ?? ++this.#lastId,
      name: phoneName(name),
      ...(key !== undefined && { key }),
      ...(device === "computer" && { device }),
    });
    this.#changed();
  }

  disconnected(connection: Transfers): void {
    if (this.#connected.delete(connection)) this.#changed();
  }

  /** A phone that connects again before its lost connection ended is there once, as it is now. */
  list(): PhoneByHand[] {
    const phones = new Map<string | number, PhoneByHand>();
    for (const phone of this.#connected.values()) phones.set(phone.key ?? phone.id, phone);
    return [...phones.values()];
  }

  follow(changed: () => void): () => void {
    this.#followers.add(changed);
    return () => {
      this.#followers.delete(changed);
    };
  }

  #changed(): void {
    for (const follower of this.#followers) follower();
  }
}
