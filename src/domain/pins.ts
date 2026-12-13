import { haversineM, medianPoint, type LatLng } from "./geo.ts";
import type { StoreFormat } from "../config.ts";

/**
 * Self-learning shop pins (spec §6). Shops start without coordinates; check-in locations
 * teach the pin. Pure functions — no DB — so the rules are unit-testable.
 */
export type LocationStatus = "unknown" | "learning" | "locked" | "approved";

export interface PinSample extends LatLng {
  /** Local date (YYYY-MM-DD) of the visit. Only one sample per day is kept. */
  date: string;
  accuracy?: number | null;
  visitId?: number;
}

export interface PinState {
  status: LocationStatus;
  lat: number | null;
  lng: number | null;
  samples: PinSample[];
}

export interface PinRules {
  clusterRadiusM: number; // 150
  samplesToLock: number; // 3
  maxDistanceM: Record<StoreFormat, number>; // 100 / 250
  lowAccuracyM: number; // 200
}

export interface PinResult {
  state: PinState;
  flags: string[];
  /** Distance to the pin, when a pin (provisional or final) existed before this visit. */
  distanceM: number | null;
}

/** Find `n` samples that are all within `radius` of each other (n is tiny, brute force is fine). */
export function findCluster(samples: PinSample[], n: number, radius: number): PinSample[] | null {
  const pick = (start: number, chosen: PinSample[]): PinSample[] | null => {
    if (chosen.length === n) return chosen;
    for (let i = start; i < samples.length; i++) {
      const s = samples[i]!;
      if (chosen.every((c) => haversineM(c, s) <= radius)) {
        const r = pick(i + 1, [...chosen, s]);
        if (r) return r;
      }
    }
    return null;
  };
  return pick(0, []);
}

export function applyCheckIn(
  prev: PinState,
  sample: PinSample,
  format: StoreFormat,
  rules: PinRules,
): PinResult {
  const flags: string[] = [];
  const lowAccuracy = sample.accuracy != null && sample.accuracy > rules.lowAccuracyM;
  if (lowAccuracy) flags.push("low_gps_accuracy");

  if (prev.status === "locked" || prev.status === "approved") {
    const distanceM = haversineM({ lat: prev.lat!, lng: prev.lng! }, sample);
    if (distanceM > rules.maxDistanceM[format]) flags.push("far_from_shop");
    return { state: prev, flags, distanceM };
  }

  // A fix too coarse to trust never teaches the pin.
  if (lowAccuracy) {
    const distanceM = prev.lat != null && prev.lng != null ? haversineM({ lat: prev.lat, lng: prev.lng }, sample) : null;
    return { state: prev, flags, distanceM };
  }

  if (prev.status === "unknown" || prev.samples.length === 0) {
    return {
      state: { status: "learning", lat: sample.lat, lng: sample.lng, samples: [sample] },
      flags,
      distanceM: null,
    };
  }

  // learning
  const distanceM = prev.lat != null && prev.lng != null ? haversineM({ lat: prev.lat, lng: prev.lng }, sample) : null;
  const nearSome = prev.samples.some((s) => haversineM(s, sample) <= rules.clusterRadiusM);
  if (!nearSome) flags.push("location_outlier");

  // Samples must come from visits on different days.
  if (prev.samples.some((s) => s.date === sample.date)) {
    return { state: prev, flags, distanceM };
  }

  const samples = [...prev.samples, sample];
  const cluster = findCluster(samples, rules.samplesToLock, rules.clusterRadiusM);
  if (cluster) {
    const pin = medianPoint(cluster);
    return { state: { status: "locked", lat: pin.lat, lng: pin.lng, samples }, flags, distanceM };
  }
  return { state: { status: "learning", lat: prev.lat, lng: prev.lng, samples }, flags, distanceM };
}
