import type { Account, DashboardData, Transaction } from '../app-template/src/types';

export declare const REFERENCE_DATE_MS: number;
export declare const TRANSACTION_COUNT: number;
export declare const INITIAL_CHECKING_BALANCE_CENTS: number;
export declare function getTransactions(): readonly Transaction[];
export declare function getAccounts(checkingBalanceCents: number): Account[];
export declare function getDashboardData(checkingBalanceCents: number): DashboardData;
