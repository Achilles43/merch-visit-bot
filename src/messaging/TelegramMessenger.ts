import { InlineKeyboard, InputFile, type Api } from "grammy";
import type { Messenger, OutgoingMessage } from "./Messenger.ts";

const TG_LIMIT = 4000;

/** Split long HTML on line boundaries so every chunk stays under Telegram's 4096 limit. */
export function splitMessage(html: string, limit = TG_LIMIT): string[] {
  if (html.length <= limit) return [html];
  const out: string[] = [];
  let cur = "";
  for (const line of html.split("\n")) {
    if (cur.length + line.length + 1 > limit && cur) {
      out.push(cur);
      cur = "";
    }
    cur += (cur ? "\n" : "") + line.slice(0, limit);
  }
  if (cur) out.push(cur);
  return out;
}

export class TelegramMessenger implements Messenger {
  readonly platform = "telegram";
  constructor(private api: Api) {}

  async send(chatId: string, message: OutgoingMessage) {
    const parts = splitMessage(message.html);
    for (const [i, part] of parts.entries()) {
      const last = i === parts.length - 1;
      let keyboard: InlineKeyboard | undefined;
      if (last && message.buttons?.length) {
        keyboard = new InlineKeyboard();
        for (const row of message.buttons) {
          for (const b of row) {
            // web_app buttons only work in private chats; in groups fall back to a normal link.
            if (b.webApp && !chatId.startsWith("-")) keyboard.webApp(b.text, b.webApp);
            else keyboard.url(b.text, (b.url ?? b.webApp)!);
          }
          keyboard.row();
        }
      }
      await this.api.sendMessage(chatId, part, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: keyboard });
    }
  }

  async sendDocument(chatId: string, file: { name: string; data: Buffer; caption?: string }) {
    await this.api.sendDocument(chatId, new InputFile(file.data, file.name), { caption: file.caption, parse_mode: "HTML" });
  }

  async sendPhoto(chatId: string, photo: { data: Buffer; caption?: string }) {
    await this.api.sendPhoto(chatId, new InputFile(photo.data), { caption: photo.caption, parse_mode: "HTML" });
  }
}
