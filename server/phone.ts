// Nuance Live ends a call when a tool result contains a phone number, so every
// result passes through here first. It errs on the side of removing too much.
const DIGITS = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
const NUMERALS = /\+?\(?\d(?:[\s().\-\/\u2010-\u2015\u2212]*\d){6,}/g;
const SPELLED = new RegExp(`\\b(?:${DIGITS})(?:[\\s,.\\-]+(?:${DIGITS})){6,}\\b`, "gi");
const REMOVED = "[number removed]";

export function withoutPhoneNumbers(text: string): string {
  return text.replace(NUMERALS, REMOVED).replace(SPELLED, REMOVED);
}

/** Cleans every string, key and long number in a tool result. */
export function cleanResult(value: unknown): unknown {
  if (typeof value === "string") return withoutPhoneNumbers(value);
  if (typeof value === "number") return Math.abs(value) >= 1_000_000 ? REMOVED : value;
  if (Array.isArray(value)) return value.map(cleanResult);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [withoutPhoneNumbers(key), cleanResult(inner)]),
    );
  }
  return value;
}
