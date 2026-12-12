import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { config } from '../config';

const HOUR = 60 * 60 * 1000;

/**
 * Per-shop caps on top of the per-IP throttles, so spam spread over many IPs (or one busy
 * mobile-carrier NAT) cannot flood one shop's printer. In memory: right for a single API
 * process; with more than one, move the counters to Redis or Postgres.
 */
@Injectable()
export class ShopLimits {
  private readonly hits = new Map<string, number[]>();

  /** Orders started at one shop per hour. */
  order(shopId: string) {
    this.take(`order:${shopId}`, config.limits.ordersPerShopHour, 'This shop is getting too many orders right now. Try again in a few minutes.');
  }

  /** Files uploaded to one shop per hour. */
  upload(shopId: string) {
    this.take(`upload:${shopId}`, config.limits.uploadsPerShopHour, 'This shop is getting too many files right now. Try again in a few minutes.');
  }

  private take(key: string, limit: number, message: string, now = Date.now()) {
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - HOUR);
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
    }
    recent.push(now);
    this.hits.set(key, recent);
  }
}

/** Open live-status streams per IP (each phone keeps one per order screen). */
@Injectable()
export class StreamLimits {
  private readonly open = new Map<string, number>();

  /** Open customer status streams right now (admin health page). */
  get total(): number {
    let n = 0;
    for (const v of this.open.values()) n += v;
    return n;
  }

  acquire(ip: string): () => void {
    const n = this.open.get(ip) ?? 0;
    if (n >= config.limits.streamsPerIp) throw new HttpException('Too many open order screens from this network.', HttpStatus.TOO_MANY_REQUESTS);
    this.open.set(ip, n + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.open.get(ip) ?? 1) - 1;
      if (left > 0) this.open.set(ip, left);
      else this.open.delete(ip);
    };
  }
}
