import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';

export type FlowLayer = 'wallet' | 'api' | 'db' | 'executor' | 'price' | 'chain' | 'indexer';

export interface FlowEvent {
  seq: number;
  at: string; // ISO time with ms
  orderId?: string;
  layer: FlowLayer;
  title: string;
  ok?: boolean; // false = failure step
  data?: unknown;
}

const KEEP = 500;

/**
 * Developer visibility: records each step an order takes through the system
 * (API -> DB -> executor -> chain -> indexer -> DB) so the UI can show the data flow live.
 * In-memory only; purely observational, never affects execution.
 */
@Injectable()
export class FlowService {
  private seq = 0;
  private readonly buf: FlowEvent[] = [];
  /** quote nonce -> flow id, so the indexer's steps join the quote's steps (memory only). */
  private readonly byNonce = new Map<string, string>();
  readonly events$ = new Subject<FlowEvent>();

  linkNonce(nonce: bigint | string, flowId: string) {
    this.byNonce.set(nonce.toString(), flowId);
    if (this.byNonce.size > KEEP) this.byNonce.delete(this.byNonce.keys().next().value!);
  }

  idForNonce(nonce: bigint | string | undefined): string | undefined {
    return nonce === undefined ? undefined : this.byNonce.get(nonce.toString());
  }

  emit(e: Omit<FlowEvent, 'seq' | 'at'>) {
    const ev: FlowEvent = { ...e, seq: ++this.seq, at: new Date().toISOString(), data: plain(e.data) };
    this.buf.push(ev);
    if (this.buf.length > KEEP) this.buf.shift();
    this.events$.next(ev);
  }

  recent(orderId?: string): FlowEvent[] {
    return orderId ? this.buf.filter((e) => e.orderId === orderId) : [...this.buf];
  }
}

/** bigint/Decimal/Date -> JSON-safe strings. */
function plain(v: unknown): unknown {
  if (v === undefined) return undefined;
  return JSON.parse(
    JSON.stringify(v, (_, x) => {
      if (typeof x === 'bigint') return x.toString();
      if (x && typeof x === 'object' && typeof (x as { toFixed?: unknown }).toFixed === 'function' && 'd' in x) {
        return (x as { toFixed(n: number): string }).toFixed(0); // Prisma Decimal
      }
      return x;
    }),
  );
}
