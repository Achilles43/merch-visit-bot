/**
 * Photo timestamps and the "old photo" rule.
 *
 * Every photo carries four times:
 *   exif      – EXIF DateTimeOriginal written by the camera (phone clock, may be missing)
 *   file      – File.lastModified, when the camera app wrote the file (phone clock)
 *   attached  – when the Mini App received the file from the camera (phone clock)
 *   received  – when the server got the upload (server clock)
 *
 * The rule compares exif/file against attached. All three come from the same phone clock,
 * so a phone with a wrong clock or time zone can't trigger a false flag. A fresh camera
 * shot is attached within seconds; a gallery pick is minutes, hours or days old. Checking
 * EXIF too catches gallery copies whose file time was reset to "now".
 */
export interface PhotoMeta {
  exif: number | null; // epoch ms
  file: number | null;
  attached: number | null;
}

export interface PhotoTimes {
  exifTakenAt: Date | null;
  fileModifiedAt: Date | null;
  attachedAt: Date | null;
  receivedAt: Date;
  takenAt: Date;
}

const MIN_PLAUSIBLE = Date.UTC(2015, 0, 1);

function toDate(v: unknown): Date | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < MIN_PLAUSIBLE) return null;
  return new Date(n);
}

/** Parse what the Mini App sent. Accepts the meta object or a legacy bare lastModified number. */
export function parsePhotoMeta(raw: unknown): PhotoMeta {
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    return { exif: toDate(o.exif)?.getTime() ?? null, file: toDate(o.file)?.getTime() ?? null, attached: toDate(o.attached)?.getTime() ?? null };
  }
  return { exif: null, file: toDate(raw)?.getTime() ?? null, attached: null };
}

export function photoTimes(meta: PhotoMeta, receivedAt: Date): PhotoTimes {
  const exifTakenAt = meta.exif !== null ? new Date(meta.exif) : null;
  const fileModifiedAt = meta.file !== null ? new Date(meta.file) : null;
  const attachedAt = meta.attached !== null ? new Date(meta.attached) : null;
  return { exifTakenAt, fileModifiedAt, attachedAt, receivedAt, takenAt: exifTakenAt ?? fileModifiedAt ?? receivedAt };
}

export interface StaleResult { stale: boolean; ageSec: number | null; source: "exif" | "file" | null }

/**
 * Old-photo rule. maxAgeSec is the Mini App's limit (120 s); the server adds slackSec for
 * slow phones before flagging, since the app already blocks the obvious cases.
 */
export function checkStale(meta: PhotoMeta, maxAgeSec: number, slackSec = 60): StaleResult {
  if (meta.attached === null) return { stale: false, ageSec: null, source: null };
  let worst: StaleResult = { stale: false, ageSec: null, source: null };
  for (const source of ["exif", "file"] as const) {
    const t = meta[source];
    if (t === null) continue;
    const ageSec = Math.round((meta.attached - t) / 1000);
    if (worst.ageSec === null || ageSec > worst.ageSec) worst = { stale: false, ageSec, source };
  }
  if (worst.ageSec !== null) worst.stale = worst.ageSec > maxAgeSec + slackSec;
  return worst;
}
