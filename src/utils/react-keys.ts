/**
 * Pairs each item with a React key derived from its content. Repeated content
 * gets an occurrence counter, so keys stay unique without falling back to the
 * array index and follow the item when the list is reordered.
 */
export function withContentKeys<T>(
  items: readonly T[],
  toKey: (item: T) => string
): { key: string; item: T }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = toKey(item);
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    // Encoding the pair keeps keys collision-free even when content
    // happens to look like an earlier item's suffixed key.
    return { key: JSON.stringify([base, occurrence]), item };
  });
}
