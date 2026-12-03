// Framework-free on purpose: Astro pages without islands use it from a plain
// <script>, so measuring never pulls React onto a page.

export interface BenchmarkMetrics {
  /** Which benchmark example produced these numbers. */
  variant: string;
  /** Path of the document that was loaded. */
  path: string;
  /** Time to first byte of the HTML document. */
  ttfbMs: number | null;
  /** First Contentful Paint. */
  fcpMs: number | null;
  /** Document parsed, deferred scripts about to run (browser-reported). */
  domInteractiveMs: number | null;
  /**
   * The page responds to input: the SPA has rendered its data, or every Astro
   * island has hydrated (DOMContentLoaded when a page has no islands).
   */
  timeToInteractiveMs: number;
}

declare global {
  interface Window {
    /** Read by the benchmark harness (bench/bench.mjs). */
    __LUXEL_BENCH__?: BenchmarkMetrics;
  }
}

const round = (ms: number): number => Math.round(ms * 10) / 10;
let started = false;

/**
 * Logs TTFB, FCP and time-to-interactive once per document load, using only the
 * native Performance API. FCP may not exist yet when the app becomes
 * interactive, so it is observed (buffered) and reported when the browser
 * records it; a hidden tab never paints, so the report is flushed without it
 * after a timeout.
 */
export function markInteractive(variant: string, interactiveAtMs: number = performance.now()): void {
  if (started) return;
  started = true;

  const nav = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;
  const metrics: BenchmarkMetrics = {
    variant,
    path: location.pathname,
    ttfbMs: nav ? round(nav.responseStart) : null,
    fcpMs: null,
    domInteractiveMs: nav ? round(nav.domInteractive) : null,
    timeToInteractiveMs: round(interactiveAtMs),
  };

  let reported = false;
  let observer: PerformanceObserver | undefined;

  const flush = (): void => {
    if (reported) return;
    reported = true;
    observer?.disconnect();
    window.clearTimeout(fallback);
    window.__LUXEL_BENCH__ = metrics;
    const fmt = (v: number | null): string => (v === null ? 'n/a' : `${v} ms`);
    console.info(
      `[benchmark] ${variant} ${metrics.path} | TTFB: ${fmt(metrics.ttfbMs)} | FCP: ${fmt(metrics.fcpMs)} | ` +
        `TTI (app interactive): ${fmt(metrics.timeToInteractiveMs)} | domInteractive: ${fmt(metrics.domInteractiveMs)}`,
    );
    console.info('[benchmark:json]', JSON.stringify(metrics));
  };

  const fallback = window.setTimeout(flush, 5_000);

  if (PerformanceObserver.supportedEntryTypes.includes('paint')) {
    observer = new PerformanceObserver((list) => {
      const fcp = list.getEntries().find((entry) => entry.name === 'first-contentful-paint');
      if (fcp) {
        metrics.fcpMs = round(fcp.startTime);
        flush();
      }
    });
    observer.observe({ type: 'paint', buffered: true });
  } else {
    flush();
  }
}
