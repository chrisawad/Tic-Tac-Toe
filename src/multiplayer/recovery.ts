/** Only the player can rearm verification after a cancellation or rejection. */
export class Recovery {
  private timer?: number;
  private attempts = 0;
  private reason?: string;

  get paused() { return this.reason !== undefined; }
  get notice() { return this.reason; }

  cancelTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  pause(message: string) {
    this.cancelTimer();
    this.reason = message;
  }

  reset() {
    this.cancelTimer();
    this.attempts = 0;
    this.reason = undefined;
  }

  schedule(recover: () => void) {
    if (this.paused || this.timer !== undefined) return;
    const delay = Math.min(2000 * 2 ** this.attempts++, 15000);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (!this.paused) recover();
    }, delay);
  }
}
