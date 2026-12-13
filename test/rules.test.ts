import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { isImpossibleTravel, isTooShort, travelSpeedKmh } from "../src/domain/rules.ts";
import { dHash, findDuplicate, hammingDistance } from "../src/domain/phash.ts";
import { buildPlan } from "../src/domain/plan.ts";

const t = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00+04:00`);

describe("time on site", () => {
  const min = { small: 10, large: 20 };
  it("flags short visits by store format", () => {
    expect(isTooShort(t("10:00"), t("10:09"), "small", min)).toBe(true);
    expect(isTooShort(t("10:00"), t("10:10"), "small", min)).toBe(false);
    expect(isTooShort(t("10:00"), t("10:15"), "large", min)).toBe(true);
    expect(isTooShort(t("10:00"), t("10:20"), "large", min)).toBe(false);
  });
});

describe("impossible travel", () => {
  const tbilisi = { lat: 41.7151, lng: 44.8271 };
  const batumi = { lat: 41.6168, lng: 41.6367 }; // ~265 km away
  const nearby = { lat: 41.7251, lng: 44.8271 }; // ~1.1 km
  it("computes speed", () => {
    const v = travelSpeedKmh({ ...tbilisi, at: t("10:00") }, { ...batumi, at: t("11:00") });
    expect(v).toBeGreaterThan(250);
    expect(v).toBeLessThan(280);
  });
  it("flags > 80 km/h between consecutive check-ins", () => {
    expect(isImpossibleTravel({ ...tbilisi, at: t("10:00") }, { ...batumi, at: t("11:00") }, 80)).toBe(true);
    expect(isImpossibleTravel({ ...tbilisi, at: t("10:00") }, { ...nearby, at: t("10:00") }, 80)).toBe(true);
  });
  it("allows normal city driving and same-building shops", () => {
    expect(isImpossibleTravel({ ...tbilisi, at: t("10:00") }, { ...nearby, at: t("10:15") }, 80)).toBe(false);
    const nextDoor = { lat: tbilisi.lat + 0.0005, lng: tbilisi.lng };
    expect(isImpossibleTravel({ ...tbilisi, at: t("10:00") }, { ...nextDoor, at: t("10:00") }, 80)).toBe(false);
  });
});

/** Deterministic synthetic "photo": smooth gradients + blocks, seeded. */
async function fakePhoto(seed: number, w = 640, h = 480): Promise<Buffer> {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = 128 + 80 * Math.sin((x / w) * (3 + seed) + seed) * Math.cos((y / h) * (2 + seed * 1.7)) + 40 * Math.sin(((x + y) / 97) * (1 + (seed % 3)));
    const i = (y * w + x) * 3;
    raw[i] = Math.max(0, Math.min(255, v));
    raw[i + 1] = Math.max(0, Math.min(255, v * 0.9 + seed * 3));
    raw[i + 2] = Math.max(0, Math.min(255, 255 - v));
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
}

describe("pHash duplicate rule", () => {
  it("hamming distance", () => {
    expect(hammingDistance("0000000000000000", "0000000000000000")).toBe(0);
    expect(hammingDistance("ffffffffffffffff", "0000000000000000")).toBe(64);
    expect(hammingDistance("000000000000000f", "0000000000000000")).toBe(4);
  });
  it("the same photo, recompressed and resized, is a duplicate (distance ≤ 6)", async () => {
    const original = await fakePhoto(1);
    const reused = await sharp(original).resize(400).jpeg({ quality: 55 }).toBuffer();
    const d = hammingDistance(await dHash(original), await dHash(reused));
    expect(d).toBeLessThanOrEqual(6);
  });
  it("different photos are not duplicates", async () => {
    const d = hammingDistance(await dHash(await fakePhoto(1)), await dHash(await fakePhoto(5)));
    expect(d).toBeGreaterThan(6);
  });
  it("findDuplicate picks the closest earlier photo and skips the same visit", () => {
    const pool = [
      { photoId: 1, visitId: 10, phash: "00000000000000ff" },
      { photoId: 2, visitId: 11, phash: "0000000000000003" },
      { photoId: 3, visitId: 12, phash: "0000000000000000" },
    ];
    expect(findDuplicate("0000000000000001", pool, 6)).toMatchObject({ photoId: 2, distance: 1 });
    expect(findDuplicate("0000000000000000", pool, 6, 12)).toMatchObject({ photoId: 2, distance: 2 });
    expect(findDuplicate("ffffffffffffffff", pool, 6)).toBeNull();
  });
});

describe("MULTI_DAY_MODE planning", () => {
  const stops = [
    { shopId: 1, dayGroup: "1" },
    { shopId: 2, dayGroup: "1,5" },
    { shopId: 3, dayGroup: "3,4" },
  ];
  it("both: shop is required on every listed day", () => {
    expect(buildPlan(stops, 1, "both", new Set())).toEqual([{ shopId: 1, optional: false }, { shopId: 2, optional: false }]);
    expect(buildPlan(stops, 5, "both", new Set([2]))).toEqual([{ shopId: 2, optional: false }]);
  });
  it("either: offered on the first day (optional), required on the last unless already visited", () => {
    expect(buildPlan(stops, 1, "either", new Set())).toEqual([{ shopId: 1, optional: false }, { shopId: 2, optional: true }]);
    expect(buildPlan(stops, 5, "either", new Set())).toEqual([{ shopId: 2, optional: false }]);
    expect(buildPlan(stops, 5, "either", new Set([2]))).toEqual([]);
  });
});
