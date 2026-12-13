import { describe, expect, it } from "vitest";
import { signInitData, validateInitData } from "../src/web/telegramAuth.ts";
import { splitMessage } from "../src/messaging/TelegramMessenger.ts";

const TOKEN = "123456:TEST-TOKEN";

describe("Telegram initData validation", () => {
  it("accepts correctly signed data", () => {
    expect(validateInitData(signInitData({ id: 42, first_name: "გიორგი" }, TOKEN), TOKEN)?.id).toBe(42);
  });
  it("rejects a tampered payload, a wrong token and stale data", () => {
    const good = signInitData({ id: 42 }, TOKEN);
    expect(validateInitData(good.replace("42", "43"), TOKEN)).toBeNull();
    expect(validateInitData(good, "999:OTHER")).toBeNull();
    expect(validateInitData(signInitData({ id: 42 }, TOKEN, Math.floor(Date.now() / 1000) - 2 * 86400), TOKEN)).toBeNull();
    expect(validateInitData("", TOKEN)).toBeNull();
  });
});

describe("message splitting", () => {
  it("keeps chunks under the limit and loses nothing", () => {
    const text = Array.from({ length: 300 }, (_, i) => `line ${i} ${"x".repeat(30)}`).join("\n");
    const parts = splitMessage(text, 1000);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join("\n")).toBe(text);
  });
});
