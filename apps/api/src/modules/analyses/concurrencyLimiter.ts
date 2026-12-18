import { ConcurrencyLimitError } from '../../utils/errors.js';

export class ConcurrencyLimiter {
  private active = 0;

  constructor(private readonly maxConcurrent: number) {}

  get activeCount(): number {
    return this.active;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      throw new ConcurrencyLimitError();
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
    }
  }
}
