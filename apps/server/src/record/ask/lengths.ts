const pointsPerPlace = 4;

/** How long something took each time: the single times that are known, and counts of quick ones. */
export class Lengths {
  #points: { ms: number; weight: number }[] = [];
  #sorted = true;
  count = 0;

  add(ms: number): void {
    this.#put(ms, 1);
    this.count++;
  }

  /** Counts for below 1 ms, below 2 ms and so on, twice as long each time. */
  addCounts(counts: readonly number[]): void {
    for (const [place, count] of counts.entries()) {
      if (count === 0) continue;
      const from = place === 0 ? 0 : 2 ** (place - 1);
      const width = place === 0 ? 1 : from;
      for (let point = 0; point < pointsPerPlace; point++)
        this.#put(from + (width * (point + 0.5)) / pointsPerPlace, count / pointsPerPlace);
      this.count += count;
    }
  }

  /** The length that the given part of all lengths does not pass, in milliseconds. */
  at(part: number): number {
    if (!this.#sorted) this.#points.sort((a, b) => a.ms - b.ms);
    this.#sorted = true;
    let left = this.count * part;
    for (const { ms, weight } of this.#points) {
      left -= weight;
      if (left <= 1e-9) return ms;
    }
    return this.#points.at(-1)?.ms ?? 0;
  }

  #put(ms: number, weight: number) {
    this.#points.push({ ms, weight });
    this.#sorted = false;
  }
}
