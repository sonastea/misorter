// Dependency-free: imported by the build (scripts/homepage-preload-plugin.ts).

/**
 * The shared list label in `?list=`, as the app reads it, from every `list`
 * value in the query string: exactly one, non-empty, taken as written.
 * TanStack Router's default parsing would turn a digit-only label into a
 * number (losing digits past 2^53) and `true`/`false` into booleans, so a
 * share link like `?list=1234567890123456` didn't load. Links the default
 * serializer wrote quote such labels (`?list="1234567890123456"`); a quoted
 * JSON string is unquoted, which is unambiguous since labels have no quotes.
 *
 * Self-contained on purpose: scripts/homepage-preload-plugin.ts inlines its
 * source into index.html, so the preload reads the same label the app does.
 */
export function listParam(values: readonly string[]): string | undefined {
  if (values.length !== 1 || values[0] === "") return undefined;
  const value = values[0];
  if (value.length > 1 && value[0] === '"' && value[value.length - 1] === '"') {
    try {
      const unquoted: unknown = JSON.parse(value);
      if (typeof unquoted === "string") return unquoted;
    } catch {
      // Not a JSON string: the label is the text as written.
    }
  }
  return value;
}
