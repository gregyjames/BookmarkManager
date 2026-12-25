import { describe, expect, it } from "bun:test";
import { wrapSelection } from "./markdown";

describe("wrapSelection", () => {
  it("inserts and selects placeholder when selection is empty", () => {
    const result = wrapSelection("hello ", 6, 6, "**", "**", "bold text");
    expect(result.value).toBe("hello **bold text**");
    expect(result.selectionStart).toBe(8);
    expect(result.selectionEnd).toBe(17);
  });

  it("wraps existing selection and keeps inner text selected", () => {
    const result = wrapSelection("hello world", 6, 11, "*", "*", "italic");
    expect(result.value).toBe("hello *world*");
    expect(result.selectionStart).toBe(7);
    expect(result.selectionEnd).toBe(12);
  });
});
