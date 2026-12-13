/**
 * Platform-neutral messaging port. Business logic (plans, verdicts, reports) only talks to
 * this interface, so a Viber adapter can be added without touching it (see NEXT_STEPS.md).
 */
export interface Button {
  text: string;
  /** Opens the visit Mini App / web page inside the messenger. */
  webApp?: string;
  /** Plain external link. */
  url?: string;
}

export interface OutgoingMessage {
  /** Simple HTML subset: <b>, <i>, <a href>, <code>. Adapters convert or strip as needed. */
  html: string;
  buttons?: Button[][];
}

export interface Messenger {
  readonly platform: string;
  /** `chatId` is the platform's own recipient id (Telegram chat id, Viber user id, …). */
  send(chatId: string, message: OutgoingMessage): Promise<void>;
  sendDocument(chatId: string, file: { name: string; data: Buffer; caption?: string }): Promise<void>;
  sendPhoto(chatId: string, photo: { data: Buffer; caption?: string }): Promise<void>;
}

/** Used when no bot token is configured: logs instead of sending (web/admin still work). */
export class ConsoleMessenger implements Messenger {
  readonly platform = "console";
  readonly sent: Array<{ chatId: string; message: OutgoingMessage }> = [];
  async send(chatId: string, message: OutgoingMessage) {
    this.sent.push({ chatId, message });
    console.log(`[messenger → ${chatId}]\n${message.html}\n`);
  }
  async sendDocument(chatId: string, file: { name: string }) {
    console.log(`[messenger → ${chatId}] document ${file.name}`);
  }
  async sendPhoto(chatId: string, photo: { caption?: string }) {
    console.log(`[messenger → ${chatId}] photo ${photo.caption ?? ""}`);
  }
}

let current: Messenger = new ConsoleMessenger();
export const getMessenger = () => current;
export const setMessenger = (m: Messenger) => { current = m; };

export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
