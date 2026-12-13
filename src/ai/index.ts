import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { config } from "../config.ts";
import { db, schema } from "../db/index.ts";
import { SCREENING_SYSTEM, SHELF_SYSTEM } from "./prompts.ts";

export const aiEnabled = Boolean(config.anthropicKey);
const client = aiEnabled ? new Anthropic({ apiKey: config.anthropicKey, maxRetries: 2 }) : null;

export const ScreeningSchema = z.object({
  is_retail_shelf: z.boolean(),
  our_products_visible: z.boolean(),
  looks_like_screen_or_printout: z.boolean(),
  note: z.string(),
});
export type Screening = z.infer<typeof ScreeningSchema>;

export const ShelfSchema = z.object({
  shelf_share_estimate_pct: z.number(),
  price_tags_visible: z.enum(["all", "some", "none"]),
  category_fully_presented: z.boolean(),
  shelf_tidy: z.boolean(),
  score_1_10: z.number(),
  issues: z.array(z.string()),
  before_after: z.enum(["improved", "same", "worse", "not_comparable"]),
  summary: z.string(),
});
export type ShelfAnalysis = z.infer<typeof ShelfSchema>;

/** USD per 1M tokens — for the cost estimate only. Update if pricing changes. */
const PRICES: Record<string, { in: number; out: number; cacheRead: number; cacheWrite: number }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-sonnet-5-5": { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
};

async function logUsage(kind: string, model: string, visitId: number, usage: Anthropic.Usage | null, error?: string) {
  const p = PRICES[model] ?? { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  const input = usage?.input_tokens ?? 0;
  const output = usage?.output_tokens ?? 0;
  const cacheRead = usage?.cache_read_input_tokens ?? 0;
  const cacheWrite = usage?.cache_creation_input_tokens ?? 0;
  const cost = (input * p.in + output * p.out + cacheRead * p.cacheRead + cacheWrite * p.cacheWrite) / 1e6;
  await db.insert(schema.aiUsage).values({
    kind, model, visitId, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite,
    costUsd: cost.toFixed(6), ok: !error, error: error?.slice(0, 500),
  });
  console.log(`[ai] ${kind} ${model} visit=${visitId} in=${input} out=${output} cache_read=${cacheRead} cache_write=${cacheWrite} cost=$${cost.toFixed(5)}${error ? " ERROR " + error : ""}`);
}

const image = (jpeg: Buffer): Anthropic.ImageBlockParam => ({
  type: "image",
  source: { type: "base64", media_type: "image/jpeg", data: jpeg.toString("base64") },
});

async function call<T>(opts: {
  kind: string; model: string; visitId: number; system: string; content: Anthropic.ContentBlockParam[];
  schema: z.ZodType<T>; effort: "low" | "medium"; maxTokens: number;
}): Promise<T> {
  if (!client) throw new Error("AI disabled");
  try {
    const res = await client.messages.parse({
      model: opts.model,
      max_tokens: opts.maxTokens,
      // Static system prompt, cached. (Prefixes under the model's minimum silently don't cache.)
      system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
      output_config: { effort: opts.effort, format: zodOutputFormat(opts.schema) },
      messages: [{ role: "user", content: opts.content }],
    });
    if (res.stop_reason === "refusal" || !res.parsed_output) {
      const why = res.stop_reason === "refusal" ? `refusal (${res.stop_details?.category ?? "n/a"})` : `no parsed output (stop_reason=${res.stop_reason})`;
      await logUsage(opts.kind, opts.model, opts.visitId, res.usage, why);
      throw new Error(why);
    }
    await logUsage(opts.kind, opts.model, opts.visitId, res.usage);
    return res.parsed_output as T;
  } catch (e) {
    if (e instanceof Anthropic.APIError) await logUsage(opts.kind, opts.model, opts.visitId, null, `${e.status ?? ""} ${e.message}`);
    throw e;
  }
}

/** Haiku: quick screening of the "after" photo of every visit. */
export function screenPhoto(visitId: number, afterJpeg: Buffer): Promise<Screening> {
  return call({
    kind: "screening", model: config.models.screening, visitId, system: SCREENING_SYSTEM, schema: ScreeningSchema,
    effort: "low", maxTokens: 4000,
    content: [image(afterJpeg), { type: "text", text: "Screen this photo." }],
  });
}

/** Sonnet: detailed shelf analysis of the "after" photo, compared with "before" when present. */
export async function analyseShelf(visitId: number, afterJpeg: Buffer, beforeJpeg: Buffer | null, shop: { chain: string; name: string; format: string }): Promise<ShelfAnalysis> {
  const content: Anthropic.ContentBlockParam[] = [];
  if (beforeJpeg) content.push({ type: "text", text: "BEFORE photo (on arrival):" }, image(beforeJpeg));
  content.push({ type: "text", text: "AFTER photo (on leaving):" }, image(afterJpeg));
  content.push({ type: "text", text: `Shop: ${shop.chain} · ${shop.name} (${shop.format} format). Evaluate the AFTER photo.` });
  const r = await call({
    kind: "shelf", model: config.models.shelf, visitId, system: SHELF_SYSTEM, schema: ShelfSchema,
    effort: "medium", maxTokens: 8000, content,
  });
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
  return { ...r, score_1_10: clamp(r.score_1_10, 1, 10), shelf_share_estimate_pct: clamp(r.shelf_share_estimate_pct, 0, 100) };
}
