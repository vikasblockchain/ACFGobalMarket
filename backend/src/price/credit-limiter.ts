/**
 * Tracks Twelve Data API credits (1 credit per symbol per request).
 * Sliding 60s window + a UTC-day counter, so we never get 429s.
 */
export class CreditLimiter {
  private window: number[] = []; // timestamps (ms) of spent credits, last 60s
  private day = '';
  private dayCount = 0;

  constructor(
    private readonly perMin: number,
    private readonly perDay: number,
    private readonly now: () => number = Date.now,
  ) {}

  private roll() {
    const t = this.now();
    this.window = this.window.filter((x) => t - x < 60_000);
    const d = new Date(t).toISOString().slice(0, 10);
    if (d !== this.day) {
      this.day = d;
      this.dayCount = 0;
    }
  }

  available(): { minute: number; day: number } {
    this.roll();
    return { minute: this.perMin - this.window.length, day: this.perDay - this.dayCount };
  }

  /** Spend `n` credits if possible, leaving `reserve` per-minute and `dayReserve` daily credits untouched. */
  tryConsume(n: number, reserve = 0, dayReserve = 0): boolean {
    const a = this.available();
    if (a.minute - reserve < n || a.day - dayReserve < n) return false;
    const t = this.now();
    for (let i = 0; i < n; i++) this.window.push(t);
    this.dayCount += n;
    return true;
  }

  /** ms until `n` minute-credits free up (0 if available now). */
  waitMs(n: number): number {
    this.roll();
    const need = this.window.length + n - this.perMin;
    if (need <= 0) return 0;
    return Math.max(0, 60_000 - (this.now() - this.window[need - 1]));
  }
}
