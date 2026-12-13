import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "../config.ts";
import { dHash } from "../domain/phash.ts";

export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

class S3Storage implements Storage {
  private client = new S3Client({
    region: config.s3.region,
    endpoint: config.s3.endpoint || undefined,
    forcePathStyle: true,
    credentials: { accessKeyId: config.s3.accessKeyId, secretAccessKey: config.s3.secretAccessKey },
  });
  async put(key: string, body: Buffer, contentType: string) {
    await this.client.send(new PutObjectCommand({ Bucket: config.s3.bucket, Key: key, Body: body, ContentType: contentType }));
  }
  async get(key: string) {
    const res = await this.client.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: key }));
    return Buffer.from(await res.Body!.transformToByteArray());
  }
}

/** Dev fallback when no bucket is configured. NOT persistent on Railway — configure S3_* there. */
class LocalStorage implements Storage {
  private root = path.resolve("data/uploads");
  private file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(this.root + path.sep)) throw new Error("bad key");
    return p;
  }
  async put(key: string, body: Buffer) {
    await fs.mkdir(path.dirname(this.file(key)), { recursive: true });
    await fs.writeFile(this.file(key), body);
  }
  get(key: string) {
    return fs.readFile(this.file(key));
  }
}

export const usingS3 = Boolean(config.s3.bucket && config.s3.accessKeyId && config.s3.secretAccessKey);
export const storage: Storage = usingS3 ? new S3Storage() : new LocalStorage();

export interface ProcessedPhoto { s3Key: string; thumbKey: string; phash: string; jpeg: Buffer }

/** Normalise an upload: auto-rotate, max 1600px JPEG + 320px thumbnail + 64-bit dHash. */
export async function processAndStorePhoto(input: Buffer, prefix: string): Promise<ProcessedPhoto> {
  const base = sharp(input, { failOn: "none" }).rotate();
  const jpeg = await base.clone().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  const thumb = await base.clone().resize(320, 320, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
  const phash = await dHash(jpeg);
  const id = crypto.randomBytes(8).toString("hex");
  const s3Key = `${prefix}/${id}.jpg`;
  const thumbKey = `${prefix}/${id}_t.jpg`;
  await Promise.all([storage.put(s3Key, jpeg, "image/jpeg"), storage.put(thumbKey, thumb, "image/jpeg")]);
  return { s3Key, thumbKey, phash, jpeg };
}

// ---- signed links (photos + report pages are private; links carry an HMAC) ----
const secret = crypto.createHash("sha256").update(`merch-visit|${config.adminPassword}|${config.telegramToken}`).digest();

export function sign(value: string): string {
  return crypto.createHmac("sha256", secret).update(value).digest("hex").slice(0, 32);
}
export function verifySignature(value: string, sig: string | undefined): boolean {
  if (!sig) return false;
  const expected = sign(value);
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
export function mediaUrl(key: string, absolute = false): string {
  return `${absolute ? config.publicBaseUrl : ""}/media/${key}?s=${sign(key)}`;
}
