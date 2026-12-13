/** Tiny in-process job queue: bounded concurrency + retries with exponential backoff. */
export interface QueueOptions { concurrency: number; retries: number; baseDelayMs: number }

export class RetryQueue {
  private running = 0;
  private waiting: Array<() => void> = [];
  constructor(private opts: QueueOptions) {}

  /** Runs `job`; resolves with its result or rejects after all retries failed. */
  async run<T>(job: () => Promise<T>, isRetryable: (e: unknown) => boolean = () => true): Promise<T> {
    await this.acquire();
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await job();
        } catch (e) {
          if (attempt >= this.opts.retries || !isRetryable(e)) throw e;
          await new Promise((r) => setTimeout(r, this.opts.baseDelayMs * 2 ** attempt));
        }
      }
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.running < this.opts.concurrency) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(() => { this.running++; resolve(); }));
  }
  private release() {
    this.running--;
    this.waiting.shift()?.();
  }
}
