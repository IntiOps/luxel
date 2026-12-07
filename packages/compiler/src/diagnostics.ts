// The diagnostics registry is shared with `luxel check` (Sprint 6): it lives in @luxel-framework/check.
export * from '@luxel-framework/check/diagnostics';

export class CssNestingError extends Error {
  readonly code = 'LUXEL-E000';

  constructor(readonly stylesheet: number, limit: number) {
    super(`CSS exceeds the limit of ${limit} nested group rules.`);
  }
}
