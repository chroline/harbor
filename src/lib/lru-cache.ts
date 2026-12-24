export class LruCache<K, V> {
  private readonly entries = new Map<K, { value: V; weight: number }>();
  private totalWeight = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxWeight = Number.POSITIVE_INFINITY,
    private readonly weightOf: (value: V) => number = () => 1,
  ) {}

  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    // Promote to most-recently-used.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V): void {
    const weight = Math.max(0, this.weightOf(value));
    if (weight > this.maxWeight || this.maxEntries <= 0) {
      this.delete(key);
      return;
    }
    this.delete(key);
    this.entries.set(key, { value, weight });
    this.totalWeight += weight;
    while (
      this.entries.size > this.maxEntries ||
      this.totalWeight > this.maxWeight
    ) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      this.entries.delete(oldest[0]);
      this.totalWeight -= oldest[1].weight;
    }
  }

  delete(key: K): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    this.totalWeight -= existing.weight;
  }

  clear(): void {
    this.entries.clear();
    this.totalWeight = 0;
  }
}
