const maxAddresses = 1000;

/** The addresses from which the right key of a link came, for as long as one of those links works. */
export class Known {
  /** The links of each address. The address that was heard of last is at the end. */
  readonly #links = new Map<string, Set<string>>();

  has(address: string): boolean {
    return this.#links.has(address);
  }

  /** Gives the address that had to be forgotten for this one, if any. */
  add(address: string, link: string): string | undefined {
    const links = this.#links.get(address) ?? new Set();
    this.#links.delete(address);
    this.#links.set(address, links.add(link));
    if (this.#links.size <= maxAddresses) return undefined;
    const [oldest] = this.#links.keys();
    if (oldest !== undefined) this.#links.delete(oldest);
    return oldest;
  }

  /** The link ended. Gives the addresses that no other link made known. */
  end(link: string): string[] {
    const gone = [];
    for (const [address, links] of this.#links) {
      if (!links.delete(link) || links.size) continue;
      this.#links.delete(address);
      gone.push(address);
    }
    return gone;
  }
}
