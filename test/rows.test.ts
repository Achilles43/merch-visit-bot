import { describe, expect, it } from "vitest";
import { classifyRow } from "../src/domain/routeRows.ts";
import { detectFormat, normalisePhone, shopKey } from "../src/domain/shopKey.ts";

const base = { routeCode: "121 ვარკეთილი 1", chain: "მაღაზია", shopName: "შპს ნუგეში", address: "ჯავახეთის 12", amount: 120.5, day: "5,1" };

describe("junk-row skipping", () => {
  it("accepts a valid row", () => {
    const r = classifyRow(base);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.row.days).toEqual([1, 5]);
      expect(r.row.routeCode).toBe("121 ვარკეთილი 1");
      expect(r.row).not.toHaveProperty("amount"); // თანხა is never carried forward
    }
  });
  it("skips totals rows (ჯამი)", () => {
    expect(classifyRow({ ...base, routeCode: "ჯამი" })).toEqual({ ok: false, reason: "total_row" });
    expect(classifyRow({ ...base, routeCode: " ჯამი " })).toEqual({ ok: false, reason: "total_row" });
  });
  it("skips totals rows labelled სულ (seen in the real file, with no shop/day)", () => {
    expect(classifyRow({ routeCode: "სულ", chain: null, shopName: null, address: null, amount: 244, day: null }))
      .toEqual({ ok: false, reason: "total_row" });
  });
  it("skips rows with only a number in თანხა", () => {
    expect(classifyRow({ routeCode: null, chain: "", shopName: undefined, address: "", amount: 4512.3, day: null }))
      .toEqual({ ok: false, reason: "amount_only" });
  });
  it("skips rows with an empty route code", () => {
    expect(classifyRow({ ...base, routeCode: "  " })).toEqual({ ok: false, reason: "empty_route_code" });
  });
  it("skips fully blank rows, rows without a shop name, rows with a bad day", () => {
    expect(classifyRow({ routeCode: "", chain: "", shopName: "", address: "", amount: "", day: "" })).toEqual({ ok: false, reason: "blank_row" });
    expect(classifyRow({ ...base, shopName: "" })).toEqual({ ok: false, reason: "no_shop_name" });
    expect(classifyRow({ ...base, day: "7" })).toEqual({ ok: false, reason: "invalid_day" });
  });
});

describe("shop key normalisation", () => {
  it("is stable across whitespace, nbsp and case differences", () => {
    const a = shopKey("მაგნიტი", "მაგნიტი  N12 (Vazha 5)", " ვაჟა-ფშაველას 5 ");
    const b = shopKey(" მაგნიტი ", "მაგნიტი N12 (VAZHA 5)", "ვაჟა-ფშაველას 5");
    expect(a).toBe(b);
  });
  it("differs when the address differs", () => {
    expect(shopKey("ავერსი", "ავერსი", "ქუჩა 1")).not.toBe(shopKey("ავერსი", "ავერსი", "ქუჩა 2"));
  });
  it("includes the chain", () => {
    expect(shopKey("გვირილა", "ფილიალი 3", "ქუჩა 1")).not.toBe(shopKey("ავერსი", "ფილიალი 3", "ქუჩა 1"));
  });
});

describe("store format heuristic", () => {
  it("marks big chains and hyper/supermarkets as large", () => {
    expect(detectFormat("მაგნიტი", "მაგნიტი 4")).toBe("large");
    expect(detectFormat("ორი ნაბიჯი", "x")).toBe("large");
    expect(detectFormat("მაღაზია", "ჰიპერმარკეტი გლდანი")).toBe("large");
    expect(detectFormat("მაღაზია", "სუპერმარკეტი ლილო")).toBe("large");
  });
  it("defaults to small", () => {
    expect(detectFormat("მაღაზია", "ი/მ გიორგაძე")).toBe("small");
    expect(detectFormat("ავერსი", "ავერსი 12")).toBe("small");
  });
});

describe("phone normalisation", () => {
  it("reduces Georgian numbers to 9 digits", () => {
    expect(normalisePhone("+995 599 12-34-56")).toBe("599123456");
    expect(normalisePhone("995599123456")).toBe("599123456");
    expect(normalisePhone("599123456")).toBe("599123456");
    expect(normalisePhone("0599123456")).toBe("599123456");
  });
});
