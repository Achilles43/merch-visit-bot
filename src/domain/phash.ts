import sharp from "sharp";

/**
 * 64-bit difference hash (dHash): resize to 9x8 greyscale, each bit = "left pixel brighter
 * than its right neighbour". Robust to recompression/resizing, cheap to compute.
 * Stored as 16 hex chars.
 */
export function dHashFromGrey(pixels: Uint8Array | Buffer, width = 9, height = 8): string {
  let bits = 0n;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const left = pixels[y * width + x]!;
      const right = pixels[y * width + x + 1]!;
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, "0");
}

export async function dHash(image: Buffer): Promise<string> {
  const { data } = await sharp(image)
    .rotate() // honour EXIF orientation
    .greyscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return dHashFromGrey(data);
}

export function hammingDistance(a: string, b: string): number {
  let x = BigInt("0x" + a) ^ BigInt("0x" + b);
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

export interface HashedPhoto { photoId: number; visitId: number; phash: string }

/** Closest earlier photo within `maxDistance`, ignoring photos of the same visit. */
export function findDuplicate(
  phash: string,
  candidates: HashedPhoto[],
  maxDistance: number,
  ownVisitId?: number,
): (HashedPhoto & { distance: number }) | null {
  let best: (HashedPhoto & { distance: number }) | null = null;
  for (const c of candidates) {
    if (ownVisitId !== undefined && c.visitId === ownVisitId) continue;
    const distance = hammingDistance(phash, c.phash);
    if (distance <= maxDistance && (!best || distance < best.distance)) best = { ...c, distance };
  }
  return best;
}
