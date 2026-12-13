import { describe, expect, it } from "vitest";
import { checkStale, parsePhotoMeta, photoTimes } from "../src/domain/photoTimes.ts";

const T = Date.UTC(2026, 11, 14, 9, 0, 0);

describe("photo timestamps", () => {
  it("parses the meta object and the legacy bare lastModified", () => {
    expect(parsePhotoMeta({ exif: T - 1000, file: String(T - 500), attached: T })).toEqual({ exif: T - 1000, file: T - 500, attached: T });
    expect(parsePhotoMeta(T)).toEqual({ exif: null, file: T, attached: null });
    expect(parsePhotoMeta({ exif: 0, file: "junk", attached: null })).toEqual({ exif: null, file: null, attached: null });
  });
  it("takenAt prefers EXIF, then file time, then server arrival", () => {
    const recv = new Date(T + 5000);
    expect(photoTimes({ exif: T - 9000, file: T - 1000, attached: T }, recv).takenAt.getTime()).toBe(T - 9000);
    expect(photoTimes({ exif: null, file: T - 1000, attached: T }, recv).takenAt.getTime()).toBe(T - 1000);
    expect(photoTimes({ exif: null, file: null, attached: null }, recv).takenAt).toBe(recv);
  });
});

describe("old-photo rule", () => {
  it("passes a fresh camera shot", () => {
    expect(checkStale({ exif: T - 4000, file: T - 3000, attached: T }, 120)).toMatchObject({ stale: false, ageSec: 4 });
  });
  it("flags an old file", () => {
    expect(checkStale({ exif: null, file: T - 10 * 60_000, attached: T }, 120)).toMatchObject({ stale: true, source: "file", ageSec: 600 });
  });
  it("flags a gallery copy whose file time was reset but EXIF is old", () => {
    expect(checkStale({ exif: T - 3 * 86_400_000, file: T - 1000, attached: T }, 120)).toMatchObject({ stale: true, source: "exif" });
  });
  it("allows slack past the app's 2-minute limit before flagging", () => {
    expect(checkStale({ exif: null, file: T - 170_000, attached: T }, 120).stale).toBe(false);
    expect(checkStale({ exif: null, file: T - 190_000, attached: T }, 120).stale).toBe(true);
  });
  it("is immune to a wrong phone clock (all compared times are phone-clock)", () => {
    const skew = -5 * 3_600_000; // phone 5 h behind
    expect(checkStale({ exif: T + skew - 2000, file: T + skew - 2000, attached: T + skew }, 120).stale).toBe(false);
  });
  it("cannot judge without the attach time", () => {
    expect(checkStale({ exif: T - 86_400_000, file: null, attached: null }, 120)).toEqual({ stale: false, ageSec: null, source: null });
  });
});
