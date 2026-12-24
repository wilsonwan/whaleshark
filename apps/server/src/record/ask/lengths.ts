import { lengthBin } from "@whaleshark/protocol";

const pointsPerPlace = 4;

interface Point {
  ms: number;
  weight: number;
}

/** How long something took each time: the single times that are known, and counts of quick ones. */
export class Lengths {
  #single: number[] = [];
  #counted: number[] = [];
  #points: Point[] | undefined;
  count = 0;

  add(ms: number): void {
    this.#single.push(ms);
    this.count++;
    this.#points = undefined;
  }

  /** Counts for below 1 ms, below 2 ms and so on, twice as long each time. */
  addCounts(counts: readonly number[]): void {
    for (const [place, count] of counts.entries()) {
      this.#counted[place] = (this.#counted[place] ?? 0) + count;
      this.count += count;
    }
    this.#points = undefined;
  }

  addAll(others: Lengths): void {
    for (const ms of others.#single) this.add(ms);
    this.addCounts(others.#counted);
  }

  /** How many lengths there are in each bin of `lengthBin`, by the number of the bin. */
  bins(): [bin: number, count: number][] {
    const found = new Map<number, number>();
    for (const { ms, weight } of this.#sorted()) {
      const bin = lengthBin(ms);
      found.set(bin, (found.get(bin) ?? 0) + weight);
    }
    return [...found];
  }

  /** The length that the given part of all lengths does not pass, in milliseconds. */
  at(part: number): number {
    const points = this.#sorted();
    let left = this.count * part;
    for (const { ms, weight } of points) {
      left -= weight;
      if (left <= 1e-9) return ms;
    }
    return points.at(-1)?.ms ?? 0;
  }

  /** The counts are spread evenly over what each place stands for. */
  #sorted(): Point[] {
    if (this.#points) return this.#points;
    const points = this.#single.map((ms) => ({ ms, weight: 1 }));
    for (const [place, count] of this.#counted.entries()) {
      if (!count) continue;
      const from = place === 0 ? 0 : 2 ** (place - 1);
      const width = place === 0 ? 1 : from;
      for (let point = 0; point < pointsPerPlace; point++)
        points.push({
          ms: from + (width * (point + 0.5)) / pointsPerPlace,
          weight: count / pointsPerPlace,
        });
    }
    this.#points = points.sort((a, b) => a.ms - b.ms);
    return this.#points;
  }
}
