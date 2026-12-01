import { describe, expect, it } from "vite-plus/test";

import { sanitizePromptSuggestion, sanitizeThreadTitle } from "./textGenerationUtils.ts";

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );
});

describe("sanitizePromptSuggestion", () => {
  it("normalizes whitespace, unwraps surrounding quotes, and takes the first line", () => {
    expect(sanitizePromptSuggestion('  "Run the unit   tests"\nExtra explanation  ')).toBe(
      "Run the unit tests",
    );
  });

  it.each([null, "", "   ", "none", "NULL", "Delegated task abc completed", "a".repeat(241)])(
    "returns null for empty, sentinel, delegated, or oversized output: %s",
    (raw) => {
      expect(sanitizePromptSuggestion(raw)).toBeNull();
    },
  );
});
