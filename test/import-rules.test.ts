import { describe, expect, it } from "vitest";
import { roleForRoute } from "../src/importer/people.ts";
import { formatSummary, MAX_STOPS_PER_DAY, type ImportSummary } from "../src/importer/routes.ts";

describe("role from route code", () => {
  it("MARLIN routes are merchandisers, everything else pre-sellers", () => {
    expect(roleForRoute("005-MARLIN-დუშეთი")).toBe("merchandiser");
    expect(roleForRoute("012-marlin-გორი")).toBe("merchandiser");
    expect(roleForRoute("121 ვარკეთილი 1")).toBe("preseller");
    expect(roleForRoute("503 - აჭარა - ბათუმი")).toBe("preseller");
  });
});

describe("overloaded route warning", () => {
  const base: ImportSummary = {
    parse: { sheets: 1, sheetsWithoutHeader: [], rowsRead: 1, rowsValid: 1, skipped: {} },
    routeCodes: ["A"], uniqueShops: 1, shopsCreated: 1, shopsUpdated: 0, shopsReactivated: 0, shopsDeactivated: 0,
    stopsActive: 1, stopsDeactivated: 0, stopsPerWeekday: { 1: 1 }, overloaded: [],
  };
  it("is silent when every route/day is within the limit", () => {
    expect(MAX_STOPS_PER_DAY).toBe(35);
    expect(formatSummary(base)).not.toContain("WARNING");
  });
  it("lists routes with more than 35 stops on a weekday", () => {
    const text = formatSummary({ ...base, overloaded: [{ routeCode: "121 ვარკეთილი 1", weekday: 2, stops: 81 }] });
    expect(text).toContain("WARNING");
    expect(text).toContain("121 ვარკეთილი 1 — Tue: 81 stops");
  });
});
