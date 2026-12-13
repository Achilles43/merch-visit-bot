import { describe, expect, it } from "vitest";
import { dayGroup, parseDays } from "../src/domain/days.ts";

describe("parseDays", () => {
  it("parses single days as number or string", () => {
    expect(parseDays(1)).toEqual([1]);
    expect(parseDays("5")).toEqual([5]);
    expect(parseDays(" 3 ")).toEqual([3]);
  });
  it("parses multi-day strings and sorts them", () => {
    expect(parseDays("5,1")).toEqual([1, 5]);
    expect(parseDays("3,4")).toEqual([3, 4]);
    expect(parseDays("1, 4")).toEqual([1, 4]);
    expect(parseDays("1,4,1")).toEqual([1, 4]);
  });
  it("handles Excel turning '5,1' into the number 5.1", () => {
    expect(parseDays(5.1)).toEqual([1, 5]);
    expect(parseDays(3.4)).toEqual([3, 4]);
  });
  it("handles non-breaking spaces and other separators", () => {
    expect(parseDays("5, 1")).toEqual([1, 5]);
    expect(parseDays("2;3")).toEqual([2, 3]);
  });
  it("rejects empty and out-of-range values", () => {
    expect(parseDays("")).toEqual([]);
    expect(parseDays(null)).toEqual([]);
    expect(parseDays(undefined)).toEqual([]);
    expect(parseDays(0)).toEqual([]);
    expect(parseDays(6)).toEqual([]);
    expect(parseDays("ორშაბათი")).toEqual([]);
    expect(parseDays("1,x")).toEqual([]);
  });
  it("builds a canonical day group", () => {
    expect(dayGroup([5, 1])).toBe("1,5");
    expect(dayGroup([3])).toBe("3");
  });
});
