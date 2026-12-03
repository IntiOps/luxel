// Shapes shared by the server (shared/server) and the UI. Types only: no user
// data or generator code lives in the client template.

export type CategoryId =
  | 'income'
  | 'groceries'
  | 'dining'
  | 'transport'
  | 'utilities'
  | 'shopping'
  | 'health'
  | 'travel'
  | 'entertainment';

export type SpendCategoryId = Exclude<CategoryId, 'income'>;

export type AccountId = 'checking' | 'savings' | 'credit';

export interface Account {
  id: AccountId;
  name: string;
  number: string;
  balanceCents: number;
}

export interface Transaction {
  id: string;
  dateMs: number;
  merchant: string;
  category: CategoryId;
  account: AccountId;
  /** Positive = money in, negative = money out. */
  amountCents: number;
  status: 'completed' | 'pending';
}

export interface MonthSummary {
  /** UTC timestamp of the first day of the month. */
  monthMs: number;
  incomeCents: number;
  spendCents: number;
}

export interface CategoryTotal {
  category: SpendCategoryId;
  spendCents: number;
}

export interface DailySpend {
  dateMs: number;
  spendCents: number;
}

export interface DashboardData {
  totalBalanceCents: number;
  accounts: readonly Account[];
  months: readonly MonthSummary[];
  categories: readonly CategoryTotal[];
  /** 364 days of spending, oldest first, aligned to weeks for the heatmap. */
  dailySpend: readonly DailySpend[];
  recent: readonly Transaction[];
  pendingCount: number;
}

export interface SessionUser {
  /** Stable account owner id (the transfer store's key). */
  id: string;
  username: string;
  displayName: string;
}

/** GET /api/session. Never carries the session id: that stays in the HttpOnly cookie. */
export interface SessionInfo {
  authenticated: boolean;
  user: SessionUser | null;
  csrfToken: string;
}

/** POST /api/transfer. */
export interface TransferResult {
  transactionId: string;
  amountCents: number;
  newBalanceCents: number;
}
