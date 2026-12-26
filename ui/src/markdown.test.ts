import { describe, expect, it } from "bun:test";
import { toggleTaskAtIndex, wrapSelection } from "./markdown";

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

describe("toggleTaskAtIndex", () => {
  it("toggles unchecked and checked task items including uppercase X", () => {
    const src = "- [ ] first\n- [x] second\n- [X] third";
    expect(toggleTaskAtIndex(src, 0)).toBe("- [x] first\n- [x] second\n- [X] third");
    expect(toggleTaskAtIndex(src, 1)).toBe("- [ ] first\n- [ ] second\n- [X] third");
    expect(toggleTaskAtIndex(src, 2)).toBe("- [ ] first\n- [x] second\n- [ ] third");
  });

  it("ignores task-like lines inside fenced code blocks", () => {
    const src = "```md\n- [ ] fake\n```\n- [ ] real";
    expect(toggleTaskAtIndex(src, 0)).toBe("```md\n- [ ] fake\n```\n- [x] real");
  });

  it("returns source unchanged when index is out of range", () => {
    const src = "- [ ] only one";
    expect(toggleTaskAtIndex(src, -1)).toBe(src);
    expect(toggleTaskAtIndex(src, 5)).toBe(src);
  });
});
