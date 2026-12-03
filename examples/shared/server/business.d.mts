import type { TransferResult, TransferStore } from './store/store.d.mts';

export declare const IDEMPOTENCY_KEY: RegExp;
export declare const MAX_RECIPIENT_LENGTH: number;
export declare const MAX_AMOUNT_CENTS: number;

export type TransferOutcome = TransferResult | { status: 'invalid'; field: string; message: string };

export interface TransferService {
  store: TransferStore;
  getCheckingAccount(userId: string): Promise<{ balanceCents: number; version: number }>;
  transfer(
    userId: string,
    input: { recipient: unknown; amountCents: unknown; idempotencyKey: unknown; expectedVersion?: number },
  ): Promise<TransferOutcome>;
}

export declare function validateTransfer(input: { recipient: unknown; amountCents: unknown }):
  | { ok: true; recipient: string; amountCents: number }
  | { ok: false; field: 'recipient' | 'amountCents'; message: string };
export declare function parseAmountToCents(value: unknown): number | null;
export declare function createTransferService(store: TransferStore): TransferService;
export declare function getTransferService(): Promise<TransferService | null>;
