import { describe, expect, it } from "vitest";
import { applyCheckIn, type PinRules, type PinState } from "../src/domain/pins.ts";
import { haversineM } from "../src/domain/geo.ts";

const rules: PinRules = { clusterRadiusM: 150, samplesToLock: 3, maxDistanceM: { small: 100, large: 250 }, lowAccuracyM: 200 };
const unknown: PinState = { status: "unknown", lat: null, lng: null, samples: [] };
// ~111 m per 0.001° latitude in Tbilisi.
const at = (dLatM: number, date: string, accuracy = 15) => ({ lat: 41.7 + dLatM / 111195, lng: 44.8, date, accuracy });

describe("distance", () => {
  it("haversine is about right", () => {
    expect(haversineM({ lat: 41.7, lng: 44.8 }, { lat: 41.701, lng: 44.8 })).toBeGreaterThan(110);
    expect(haversineM({ lat: 41.7, lng: 44.8 }, { lat: 41.701, lng: 44.8 })).toBeLessThan(112);
  });
});

describe("pin learning", () => {
  it("unknown shop: first check-in becomes the first sample, no flag", () => {
    const r = applyCheckIn(unknown, at(0, "2026-12-01"), "small", rules);
    expect(r.state.status).toBe("learning");
    expect(r.state.samples).toHaveLength(1);
    expect(r.flags).toEqual([]);
  });

  it("locks at the median after 3 samples on different days within 150 m", () => {
    let s = applyCheckIn(unknown, at(0, "2026-12-01"), "small", rules).state;
    s = applyCheckIn(s, at(40, "2026-12-02"), "small", rules).state;
    expect(s.status).toBe("learning");
    const r = applyCheckIn(s, at(20, "2026-12-03"), "small", rules);
    expect(r.state.status).toBe("locked");
    expect(r.flags).toEqual([]);
    expect(haversineM({ lat: r.state.lat!, lng: r.state.lng! }, at(20, "x"))).toBeLessThan(1);
  });

  it("ignores a second sample from the same day", () => {
    let s = applyCheckIn(unknown, at(0, "2026-12-01"), "small", rules).state;
    s = applyCheckIn(s, at(10, "2026-12-01"), "small", rules).state;
    s = applyCheckIn(s, at(20, "2026-12-01"), "small", rules).state;
    expect(s.status).toBe("learning");
    expect(s.samples).toHaveLength(1);
  });

  it("flags an outlier sample while learning, and still locks on the real cluster", () => {
    let s = applyCheckIn(unknown, at(0, "2026-12-01"), "small", rules).state;
    const out = applyCheckIn(s, at(900, "2026-12-02"), "small", rules);
    expect(out.flags).toContain("location_outlier");
    s = out.state;
    s = applyCheckIn(s, at(30, "2026-12-03"), "small", rules).state;
    const r = applyCheckIn(s, at(60, "2026-12-04"), "small", rules);
    expect(r.state.status).toBe("locked");
    expect(haversineM({ lat: r.state.lat!, lng: r.state.lng! }, at(30, "x"))).toBeLessThan(1);
  });

  it("recovers when the very first sample was the wrong one", () => {
    let s = applyCheckIn(unknown, at(2000, "2026-12-01"), "small", rules).state;
    s = applyCheckIn(s, at(0, "2026-12-02"), "small", rules).state;
    s = applyCheckIn(s, at(10, "2026-12-03"), "small", rules).state;
    const r = applyCheckIn(s, at(20, "2026-12-04"), "small", rules);
    expect(r.state.status).toBe("locked");
    expect(haversineM({ lat: r.state.lat!, lng: r.state.lng! }, at(10, "x"))).toBeLessThan(1);
  });

  it("a low-accuracy fix is flagged and never teaches the pin", () => {
    const r = applyCheckIn(unknown, at(0, "2026-12-01", 450), "small", rules);
    expect(r.flags).toEqual(["low_gps_accuracy"]);
    expect(r.state.status).toBe("unknown");
  });
});

describe("distance rule on locked / approved pins", () => {
  const locked: PinState = { status: "locked", lat: 41.7, lng: 44.8, samples: [] };
  it("small shop: 100 m limit", () => {
    expect(applyCheckIn(locked, at(90, "d"), "small", rules).flags).toEqual([]);
    expect(applyCheckIn(locked, at(130, "d"), "small", rules).flags).toEqual(["far_from_shop"]);
  });
  it("large shop: 250 m limit", () => {
    expect(applyCheckIn(locked, at(130, "d"), "large", rules).flags).toEqual([]);
    expect(applyCheckIn(locked, at(300, "d"), "large", rules).flags).toEqual(["far_from_shop"]);
  });
  it("approved pins behave like locked and are never moved", () => {
    const approved: PinState = { ...locked, status: "approved" };
    const r = applyCheckIn(approved, at(500, "d"), "small", rules);
    expect(r.flags).toEqual(["far_from_shop"]);
    expect(r.state).toBe(approved);
    expect(Math.round(r.distanceM!)).toBe(500);
  });
  it("reports low accuracy together with distance", () => {
    expect(applyCheckIn(locked, at(130, "d", 300), "small", rules).flags).toEqual(["low_gps_accuracy", "far_from_shop"]);
  });
});
