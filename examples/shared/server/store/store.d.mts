export type TransferResult =
  | {
      status: 'ok';
      transactionId: string;
      amountCents: number;
      recipient: string;
      balanceCents: number;
      version: number;
      replayed?: boolean;
    }
  | { status: 'insufficient_funds' | 'state_conflict'; balanceCents: number; version: number; replayed?: boolean }
  | { status: 'idempotency_mismatch'; replayed?: boolean };

export interface TransferRequest {
  userId: string;
  recipient: string;
  amountCents: number;
  idempotencyKey: string;
  /** sha256 of the canonical request: same key + different request = mismatch. */
  requestHash: string;
  /** Optimistic concurrency (VSA stateVersion). Omitted by the baselines. */
  expectedVersion?: number;
}

export interface TransferStore {
  kind: 'postgres' | 'memory';
  getAccount(userId: string): Promise<{ balanceCents: number; version: number }>;
  transfer(request: TransferRequest): Promise<TransferResult>;
  close(): Promise<void>;
}

export declare function createPostgresStore(options: {
  connectionString: string;
  schema?: string;
  initialBalanceCents: number;
  poolSize?: number;
}): Promise<TransferStore>;
export declare function createMemoryStore(options: { initialBalanceCents: number }): TransferStore;
