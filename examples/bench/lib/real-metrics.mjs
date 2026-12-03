// Sprint 12, Block A ("mediciones indiscutibles", docs/criteria-phase2d.md): browser metrics shared by
// lab-real.mjs and pilot/pilot-real.mjs. Playwright + Chromium over CDP. Nothing here runs app code:
// the in-page part (rmInstrument) only observes (PerformanceObserver, MutationObserver, a frame probe).
//
// Every time is in milliseconds FROM NAVIGATION START (the navigation that starts the load or the task).
//
// PAINT
//   fcp / lcp (observer)  PerformanceObserver 'paint' (first-contentful-paint) and
//                         'largest-contentful-paint' (the last candidate before the read), buffered.
//   fcp / lcp (trace)     the Chrome trace (Tracing.start, categories TRACE_CATEGORIES): the
//                         `firstContentfulPaint` event and the last `largestContentfulPaint::Candidate`
//                         of the measured navigation (matched by navigationId) minus that navigation's
//                         `navigationStart` event.
//   filmstrip             the trace's `Screenshot` events (disabled-by-default-devtools.screenshot), JPEG,
//                         decoded in Node (jpeg-js from playwright-core). Algorithm (analyzeFilmstrip):
//                           - two frames differ at a pixel when any RGB channel differs by more than
//                             `pixelThreshold` (default 16 of 255: absorbs JPEG noise); diff(a, b) is the
//                             fraction of such pixels (frames of different size differ completely);
//                           - reference = the last frame captured at or before navigation start (the blank
//                             page the load replaces), or a synthetic white frame when there is none;
//                           - first visual change = the first frame after navigation start whose diff to
//                             the reference is > `changeThreshold` (default 0.0005 = 0.05 % of pixels, more
//                             than a blinking caret);
//                           - visually complete = the earliest frame F such that F and every later frame
//                             differ from the LAST frame by ≤ `completeTolerance` (default 0.002 = 0.2 %);
//                             tracing runs until the network is quiet + settleMs, so the last frame is the
//                             settled page;
//                           - speed index (informative) = Σ (1 − progress) × Δt, progress(F) =
//                             1 − diff(F, last) / diff(reference, last).
//   fvp (old, informative) the Sprint 3–11 probe: the timestamp of the first animation frame in which the
//                         screen's marker (text or selector) is in the DOM and visible (MutationObserver +
//                         requestAnimationFrame, and canvas fillText for Luxel Visual), as phase0.mjs.
// TASKS (runTask)
//   A task is a sequence of steps from navigation start to a visible result. The result is a condition
//   on the page's visible text (document.body.innerText: every `all` pattern present, every `none`
//   pattern absent). Three moments are recorded:
//     dom     the first DOM mutation after the last step was armed at which the condition holds (an
//             observer in the page; it survives same-origin navigations through sessionStorage);
//     text    the moment Playwright's waitForFunction saw the condition hold (polling every frame);
//     visual  the first filmstrip frame captured at or after `dom` that differs from the frame before it
//             by > changeThreshold (the first frame that can show the change), if it is ≤ `text` + 1 s.
//   taskMs = visual when obtainable (method 'filmstrip'), else text (method 'text-check'). A screenshot
//   is saved when the task completes.
// INTERACTION LATENCY (Event Timing)
//   PerformanceObserver type 'event' (durationThreshold 16, buffered) and 'first-input'. Entries with
//   the same interactionId are one interaction; its latency is the largest duration among them (input
//   to next paint, as INP). Entries survive same-origin navigations (saved to sessionStorage on
//   pagehide). Interactions faster than the threshold are not reported by the browser.
// STATISTICS
//   percentile: nearest rank (as phase0.mjs and every earlier sprint). summarize: p50, p75, p95 and a
//   95 % bootstrap confidence interval of the median (percentile method, ≥ 2 000 resamples, mulberry32
//   seeded by an FNV-1a hash of the series label, so a rerun on the same numbers gives the same CI).
//   compareMedians: the tie rule of docs/criteria-phase2d.md (±3 % of the reference median is a tie;
//   "igual o mejor" counts a tie as met, "mejor" as not met).
// CPU PER VIEW BY CGROUP
//   cgroupCpu: a container's CPU counter (v2 cpu.stat usage_usec, v1 cpuacct.usage in ns), from a
//   configurable cgroup root. If no counter is readable the reading is NOT MEASURED (never estimated).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/* ------------------------------------------------------------------ */
/* Throttling: the lab's 4G series profile (phase0.mjs, pilot-bench.mjs) */
/* ------------------------------------------------------------------ */

// The same numbers as phase0.mjs `THROTTLE` for --series 4g (Lighthouse slow 4G: 150 ms RTT,
// 1.6 Mbit/s down, 750 kbit/s up) and CPU ×4. real-metrics.test.mjs checks phase0.mjs still has them.
export const THROTTLE_4G = Object.freeze({ latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, cpu: 4 });

export async function applyThrottle(cdp, throttle = THROTTLE_4G) {
  await cdp.send('Network.enable');
  if (!throttle) return;
  const { cpu, ...network } = throttle;
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...network });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpu });
}

/* ------------------------------------------------------------------ */
/* Statistics                                                          */
/* ------------------------------------------------------------------ */

const finite = (xs) => xs.filter((v) => typeof v === 'number' && Number.isFinite(v));

/** Nearest-rank percentile (q in [0, 1]); null for an empty series. */
export function percentile(xs, q) {
  const sorted = finite(xs).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

/** Deterministic PRNG (mulberry32): a function returning floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit seed from a label (FNV-1a) mixed with a base seed. */
export function seedFrom(label, base = 12) {
  let h = 0x811c9dc5;
  for (const ch of String(label)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h ^ base) >>> 0;
}

/** 95 % (default) bootstrap CI of the median, percentile method. */
export function bootstrapMedianCI(xs, { resamples = 2000, seed = 12, level = 0.95 } = {}) {
  const data = finite(xs);
  if (data.length === 0) return null;
  if (resamples < 2000) throw new Error('the bootstrap needs at least 2 000 resamples (Sprint 12 rule)');
  const random = mulberry32(seed);
  const medians = new Float64Array(resamples);
  const sample = new Float64Array(data.length);
  for (let r = 0; r < resamples; r += 1) {
    for (let i = 0; i < data.length; i += 1) sample[i] = data[Math.floor(random() * data.length)];
    sample.sort();
    medians[r] = sample[Math.ceil(0.5 * sample.length) - 1];
  }
  medians.sort();
  const alpha = (1 - level) / 2;
  const at = (q) => medians[Math.min(resamples - 1, Math.max(0, Math.ceil(q * resamples) - 1))];
  return { low: at(alpha), high: at(1 - alpha), level, resamples, seed };
}

/** p50, p75, p95, the bootstrap CI of the median, min, max and n. `label` seeds the bootstrap. */
export function summarize(xs, { label = '', seed, resamples = 2000 } = {}) {
  const data = finite(xs);
  const round = (v) => (v === null || v === undefined ? null : Number(v.toFixed(2)));
  if (data.length === 0) return { n: 0, p50: null, p75: null, p95: null, ci95: null, min: null, max: null };
  const ci = bootstrapMedianCI(data, { resamples, seed: seed ?? seedFrom(label) });
  return {
    n: data.length,
    p50: round(percentile(data, 0.5)),
    p75: round(percentile(data, 0.75)),
    p95: round(percentile(data, 0.95)),
    ci95: { low: round(ci.low), high: round(ci.high), level: ci.level, resamples: ci.resamples, seed: ci.seed },
    min: round(Math.min(...data)),
    max: round(Math.max(...data)),
  };
}

/**
 * The tie rule (docs/criteria-phase2d.md, rule 3): two medians within ±tolerance of the reference are a
 * tie. requirement 'equal-or-better' ("igual o mejor") counts a tie as met; 'better' ("mejor") does not.
 * Lower is better unless lowerIsBetter is false.
 */
export function compareMedians(candidate, reference, { tolerance = 0.03, requirement = 'equal-or-better', lowerIsBetter = true } = {}) {
  if (typeof candidate !== 'number' || typeof reference !== 'number' || !Number.isFinite(candidate) || !Number.isFinite(reference)) return { outcome: 'NOT MEASURED', met: null };
  const ratio = reference === 0 ? (candidate === 0 ? 1 : Number.POSITIVE_INFINITY) : candidate / reference;
  const tie = Math.abs(candidate - reference) <= tolerance * Math.abs(reference);
  const better = lowerIsBetter ? candidate < reference : candidate > reference;
  const outcome = tie ? 'tie' : better ? 'better' : 'worse';
  const met = outcome === 'better' || (outcome === 'tie' && requirement === 'equal-or-better');
  return { candidate, reference, ratio: Number(ratio.toFixed(4)), tolerance, requirement, outcome, met };
}

/* ------------------------------------------------------------------ */
/* In-page observation (an init script: runs before any app script)    */
/* ------------------------------------------------------------------ */

/**
 * cfg: { marker: { text?: string, regex?: string, selector?: string } | null,
 *        result: { all: string[], none: string[] } | null   (regex sources),
 *        storageKey: string }
 * Writes window.__rm. Measurement only: it never changes the page.
 */
export function rmInstrument(cfg) {
  const key = cfg.storageKey || '__luxel_bench_rm';
  const now = () => performance.timeOrigin + performance.now();
  const rm = (window.__rm = { origin: performance.timeOrigin, paints: {}, lcp: null, fvp: null, fvpSource: null, events: [], firstInput: null, resultAt: null, prior: { events: [], firstInput: null } });
  let stored = null;
  try {
    stored = JSON.parse(sessionStorage.getItem(key) || 'null');
  } catch {}
  if (stored) rm.prior = { events: stored.events || [], firstInput: stored.firstInput || null };
  let armed = Boolean(stored && stored.armed);
  const ev = (e) => ({ origin: performance.timeOrigin, id: e.interactionId || 0, name: e.name, start: e.startTime, processingStart: e.processingStart, processingEnd: e.processingEnd, duration: e.duration });
  const observe = (type, options, fn) => {
    try {
      const po = new PerformanceObserver((list) => fn(list.getEntries()));
      po.observe({ type, buffered: true, ...options });
      return po;
    } catch {
      return null;
    }
  };
  observe('paint', {}, (entries) => {
    for (const e of entries) rm.paints[e.name] = e.startTime;
  });
  observe('largest-contentful-paint', {}, (entries) => {
    const last = entries[entries.length - 1];
    rm.lcp = last.startTime;
    rm.lcpElement = last.element ? last.element.tagName : null;
  });
  const eventPo = observe('event', { durationThreshold: 16 }, (entries) => {
    for (const e of entries) rm.events.push(ev(e));
  });
  const firstPo = observe('first-input', {}, (entries) => {
    if (entries[0]) rm.firstInput = ev(entries[0]);
  });
  const save = () => {
    try {
      for (const e of eventPo ? eventPo.takeRecords() : []) rm.events.push(ev(e));
      for (const e of firstPo ? firstPo.takeRecords() : []) rm.firstInput = rm.firstInput || ev(e);
      sessionStorage.setItem(key, JSON.stringify({ armed, events: rm.prior.events.concat(rm.events), firstInput: rm.prior.firstInput || rm.firstInput }));
    } catch {}
  };
  addEventListener('pagehide', save, { capture: true });
  rm.arm = () => {
    armed = true;
    rm.resultAt = null;
    save();
    check();
  };
  // The result condition, evaluated on DOM changes once armed (the last step of a task).
  const all = ((cfg.result && cfg.result.all) || []).map((s) => new RegExp(s));
  const none = ((cfg.result && cfg.result.none) || []).map((s) => new RegExp(s));
  rm.holds = () => {
    const text = document.body ? document.body.innerText : '';
    return all.every((r) => r.test(text)) && !none.some((r) => r.test(text));
  };
  const check = () => {
    if (!armed || rm.resultAt !== null || !all.length) return;
    if (rm.holds()) rm.resultAt = now();
  };
  // Old FVP (informative): the first animation frame whose DOM shows the marker.
  const marker = cfg.marker || null;
  const markerRe = marker && (marker.regex || marker.text) ? new RegExp(marker.regex || marker.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : null;
  const shownSelector = () => {
    const el = document.querySelector(marker.selector);
    return Boolean(el && el.getBoundingClientRect().width > 0);
  };
  const shownText = () => Boolean(document.body && markerRe.test(document.body.innerText));
  window.__rmHasMarker = Boolean(marker);
  let probing = false;
  let retries = 0;
  const probe = (source) => {
    if (!marker || rm.fvp !== null || probing) return;
    probing = true;
    requestAnimationFrame((ts) => {
      probing = false;
      if (rm.fvp !== null) return;
      if (marker.selector ? shownSelector() : shownText()) {
        rm.fvp = ts;
        rm.fvpSource = source;
      } else if (seenMarker && retries < 600) {
        // The marker is in the DOM but not visible yet (CSS pending): look again next frame.
        retries += 1;
        probe(source);
      }
    });
  };
  let seenMarker = false;
  new MutationObserver((list) => {
    check();
    if (!marker || rm.fvp !== null) return;
    const hit = () => {
      seenMarker = true;
      probe('dom');
    };
    for (const m of list) {
      if (marker.selector) {
        for (const n of m.addedNodes) if (n.nodeType === 1 && (n.matches(marker.selector) || n.querySelector(marker.selector))) return hit();
      } else {
        if (m.type === 'characterData' && markerRe.test(m.target.data)) return hit();
        for (const n of m.addedNodes) if (markerRe.test(n.textContent || '')) return hit();
      }
    }
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
  if (markerRe && typeof CanvasRenderingContext2D !== 'undefined') {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function measured(text, ...rest) {
      const out = fillText.call(this, text, ...rest);
      if (rm.fvp === null && markerRe.test(String(text))) {
        rm.fvp = performance.now();
        rm.fvpSource = 'canvas';
      }
      return out;
    };
  }
  addEventListener('DOMContentLoaded', () => {
    check();
    probe('dom');
  });
}

/** Reads what rmInstrument recorded, plus navigation timing. */
export async function readPage(page) {
  return page.evaluate(() => {
    const rm = window.__rm;
    const nav = performance.getEntriesByType('navigation')[0];
    return {
      timeOrigin: performance.timeOrigin,
      ttfb: nav ? nav.responseStart : null,
      domContentLoaded: nav ? nav.domContentLoadedEventEnd : null,
      loadEvent: nav ? nav.loadEventEnd : null,
      fcp: rm ? (rm.paints['first-contentful-paint'] ?? null) : null,
      fp: rm ? (rm.paints['first-paint'] ?? null) : null,
      lcp: rm ? rm.lcp : null,
      lcpElement: rm ? (rm.lcpElement ?? null) : null,
      fvp: rm ? rm.fvp : null,
      fvpSource: rm ? rm.fvpSource : null,
      resultAt: rm ? rm.resultAt : null,
      events: rm ? rm.prior.events.concat(rm.events) : [],
      firstInput: rm ? rm.prior.firstInput || rm.firstInput : null,
    };
  });
}

/** Event Timing entries grouped into interactions (latency = the largest duration of the group). */
export function groupInteractions(entries, { since = -Infinity } = {}) {
  const groups = new Map();
  for (const e of entries) {
    if (!e.id) continue;
    const at = e.origin + e.start;
    if (at < since) continue;
    const key = `${e.origin}|${e.id}`;
    const g = groups.get(key) ?? { id: e.id, epochStart: at, names: new Set(), duration: 0 };
    g.names.add(e.name);
    g.duration = Math.max(g.duration, e.duration);
    g.epochStart = Math.min(g.epochStart, at);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.epochStart - b.epochStart).map((g) => ({ id: g.id, epochStart: g.epochStart, types: [...g.names].sort(), duration: g.duration }));
}

/* ------------------------------------------------------------------ */
/* Network accounting (bytes per screen)                               */
/* ------------------------------------------------------------------ */

export function attachNetwork(cdp) {
  let entries = new Map();
  cdp.on('Network.requestWillBeSent', (e) => {
    const r = entries.get(e.requestId) ?? { finished: false };
    Object.assign(r, { url: e.request.url, type: e.type, method: e.request.method });
    entries.set(e.requestId, r);
  });
  cdp.on('Network.responseReceived', (e) => {
    const r = entries.get(e.requestId) ?? { url: e.response.url, finished: false };
    Object.assign(r, { type: e.type, status: e.response.status, fromCache: e.response.fromDiskCache || e.response.fromServiceWorker || false });
    entries.set(e.requestId, r);
  });
  cdp.on('Network.loadingFinished', (e) => {
    const r = entries.get(e.requestId);
    if (r) Object.assign(r, { finished: true, encoded: e.encodedDataLength });
  });
  cdp.on('Network.loadingFailed', (e) => {
    const r = entries.get(e.requestId);
    if (r) Object.assign(r, { finished: true, failed: e.errorText, encoded: 0 });
  });
  return {
    reset() {
      entries = new Map([...entries].filter(([, r]) => !r.finished));
    },
    pending() {
      return [...entries.values()].filter((r) => !r.finished && r.url && !/\/favicon/.test(r.url)).length;
    },
    /** Encoded bytes received (headers + body, as Chrome counts them), all and scripts only. */
    totals() {
      const done = [...entries.values()].filter((r) => r.finished && r.url && !/\/favicon/.test(r.url));
      const sum = (list) => list.reduce((n, r) => n + (r.encoded ?? 0), 0);
      const scripts = done.filter((r) => r.type === 'Script');
      return { requests: done.length, bytes: sum(done), jsBytes: sum(scripts), jsRequests: scripts.length, jsFiles: scripts.map((r) => new URL(r.url).pathname) };
    },
  };
}

export async function networkQuiet(net, { quietMs = 300, timeout = 30_000 } = {}) {
  const deadline = Date.now() + timeout;
  let calmSince = Date.now();
  while (Date.now() < deadline) {
    if (net.pending() > 0) calmSince = Date.now();
    else if (Date.now() - calmSince >= quietMs) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* Chrome trace                                                        */
/* ------------------------------------------------------------------ */

export const TRACE_CATEGORIES = ['devtools.timeline', 'loading', 'blink.user_timing', 'disabled-by-default-devtools.screenshot'];

export async function startTrace(cdp) {
  await cdp.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: TRACE_CATEGORIES, recordMode: 'recordUntilFull' } });
}

export async function stopTrace(cdp) {
  const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.end');
  const { stream } = await done;
  const chunks = [];
  for (;;) {
    const c = await cdp.send('IO.read', { handle: stream, size: 1 << 20 });
    chunks.push(c.base64Encoded ? Buffer.from(c.data, 'base64') : Buffer.from(c.data));
    if (c.eof) break;
  }
  await cdp.send('IO.close', { handle: stream });
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return Array.isArray(parsed) ? parsed : parsed.traceEvents;
}

/**
 * The navigation a measurement starts with, and its paint events. `url` (optional) selects the main
 * frame's navigationStart whose document URL starts with it; otherwise the first main-frame
 * navigationStart with a URL. FCP and LCP are matched to it by navigationId.
 */
export function traceNavigation(events, { url } = {}) {
  const starts = events
    .filter((e) => e.name === 'navigationStart' && e.args?.data?.isLoadingMainFrame && (e.args.data.isOutermostMainFrame ?? true) && e.args.data.documentLoaderURL)
    .sort((a, b) => a.ts - b.ts);
  const nav = url ? (starts.find((e) => e.args.data.documentLoaderURL.startsWith(url)) ?? starts[0]) : starts[0];
  if (!nav) return null;
  const id = nav.args.data.navigationId;
  const mine = (e) => e.args?.data?.navigationId === id;
  const fcp = events.find((e) => e.name === 'firstContentfulPaint' && mine(e));
  const lcps = events.filter((e) => e.name === 'largestContentfulPaint::Candidate' && mine(e)).sort((a, b) => a.ts - b.ts);
  const invalidated = events.some((e) => e.name === 'largestContentfulPaint::Invalidate' && mine(e));
  const lcp = lcps.at(-1);
  return {
    navStartTs: nav.ts,
    navigationId: id,
    url: nav.args.data.documentLoaderURL,
    fcp: fcp ? (fcp.ts - nav.ts) / 1000 : null,
    lcp: lcp && !invalidated ? (lcp.ts - nav.ts) / 1000 : null,
    lcpCandidates: lcps.length,
    lcpType: lcp?.args?.data?.type ?? null,
  };
}

/** The trace's screenshots, sorted by time: { ts (µs, trace clock), jpeg (Buffer) }. */
export function screenshotFrames(events) {
  return events
    .filter((e) => e.name === 'Screenshot' && e.args?.snapshot)
    .map((e) => ({ ts: e.ts, jpeg: Buffer.from(e.args.snapshot, 'base64') }))
    .sort((a, b) => a.ts - b.ts);
}

let jpegDecoder;
function jpeg() {
  if (jpegDecoder !== undefined) return jpegDecoder;
  try {
    const require = createRequire(import.meta.url);
    jpegDecoder = require('playwright-core/lib/utilsBundle').jpegjs ?? null;
  } catch {
    jpegDecoder = null;
  }
  return jpegDecoder;
}

/** Decodes JPEG frames to RGBA ({ ts, width, height, data }). Null when no decoder is available. */
export function decodeFrames(frames) {
  const decoder = jpeg();
  if (!decoder) return null;
  return frames.map((f) => {
    const img = decoder.decode(f.jpeg, { useTArray: true, formatAsRGBA: true });
    return { ts: f.ts, width: img.width, height: img.height, data: img.data };
  });
}

/** Fraction of pixels whose largest RGB difference exceeds pixelThreshold (1 for different sizes). */
export function frameDiff(a, b, { pixelThreshold = 16 } = {}) {
  if (a.width !== b.width || a.height !== b.height) return 1;
  const d1 = a.data;
  const d2 = b.data;
  let changed = 0;
  for (let i = 0; i < d1.length; i += 4) {
    if (Math.abs(d1[i] - d2[i]) > pixelThreshold || Math.abs(d1[i + 1] - d2[i + 1]) > pixelThreshold || Math.abs(d1[i + 2] - d2[i + 2]) > pixelThreshold) changed += 1;
  }
  return changed / (d1.length / 4);
}

export function blankFrame(width, height, ts = 0) {
  const data = new Uint8Array(width * height * 4).fill(255);
  return { ts, width, height, data };
}

export const FILMSTRIP_DEFAULTS = Object.freeze({ pixelThreshold: 16, changeThreshold: 0.0005, completeTolerance: 0.002 });

/** First visual change, visually complete and speed index (ms from navStartTs). See the header. */
export function analyzeFilmstrip(frames, { navStartTs, pixelThreshold = FILMSTRIP_DEFAULTS.pixelThreshold, changeThreshold = FILMSTRIP_DEFAULTS.changeThreshold, completeTolerance = FILMSTRIP_DEFAULTS.completeTolerance } = {}) {
  if (!frames || frames.length === 0) return { frames: 0, firstVisualChange: null, visuallyComplete: null, speedIndex: null, reference: null };
  const before = frames.filter((f) => f.ts <= navStartTs);
  const after = frames.filter((f) => f.ts > navStartTs);
  if (after.length === 0) return { frames: frames.length, firstVisualChange: null, visuallyComplete: null, speedIndex: null, reference: null };
  const reference = before.length ? before.at(-1) : blankFrame(after[0].width, after[0].height, navStartTs);
  const referenceKind = before.length ? 'last frame before navigation start' : 'synthetic white frame';
  const opts = { pixelThreshold };
  const ms = (ts) => Number(((ts - navStartTs) / 1000).toFixed(1));
  const first = after.find((f) => frameDiff(f, reference, opts) > changeThreshold);
  const last = after.at(-1);
  const toLast = after.map((f) => frameDiff(f, last, opts));
  let complete = after.length - 1;
  while (complete > 0 && toLast[complete - 1] <= completeTolerance) complete -= 1;
  // If the screen never changed from the reference, nothing was painted: no visual change.
  const visuallyComplete = first ? after[Math.max(complete, after.indexOf(first))] : null;
  const total = frameDiff(reference, last, opts);
  let speedIndex = null;
  if (first && total > 0) {
    let si = 0;
    let t = navStartTs;
    let progress = 0;
    for (let i = 0; i < after.length; i += 1) {
      si += (1 - progress) * (after[i].ts - t);
      t = after[i].ts;
      progress = Math.max(0, Math.min(1, 1 - toLast[i] / total));
    }
    speedIndex = Number((si / 1000).toFixed(1));
  }
  return {
    frames: after.length,
    reference: referenceKind,
    firstVisualChange: first ? ms(first.ts) : null,
    visuallyComplete: visuallyComplete ? ms(visuallyComplete.ts) : null,
    speedIndex,
    frameTimes: after.map((f) => ms(f.ts)),
  };
}

/** The first frame at or after `ts` that differs from the frame before it by > changeThreshold. */
export function firstChangedFrameAfter(frames, ts, { pixelThreshold = FILMSTRIP_DEFAULTS.pixelThreshold, changeThreshold = FILMSTRIP_DEFAULTS.changeThreshold } = {}) {
  for (let i = 1; i < frames.length; i += 1) {
    if (frames[i].ts < ts) continue;
    if (frameDiff(frames[i], frames[i - 1], { pixelThreshold }) > changeThreshold) return frames[i];
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* One measured load                                                   */
/* ------------------------------------------------------------------ */

/**
 * A cold (or warm) load of `url` in `page` (whose context already has rmInstrument as init script),
 * with the trace, the network log and the in-page observers. `ready(page)` waits for the
 * implementation's own "interactive" signal (optional). Returns the paint metrics, the filmstrip,
 * bytes, and the old FVP.
 */
export async function measureLoad(page, cdp, net, url, { ready, quietMs = 300, settleMs = 700, timeout = 60_000, trace = true, expectPath } = {}) {
  net.reset();
  if (trace) await startTrace(cdp);
  let traceEvents = null;
  try {
    const response = await page.goto(url, { waitUntil: 'load', timeout });
    if (!response || response.status() >= 400) throw new Error(`${url} answered ${response?.status()}`);
    if (expectPath && new URL(page.url()).pathname !== expectPath) throw new Error(`${url} ended at ${page.url()}`);
    if (ready) await ready(page);
    // The screen's marker must show (else the run fails); LCP gets a short grace period.
    await page.waitForFunction(() => window.__rm && (window.__rm.fvp !== null || !window.__rmHasMarker), null, { timeout, polling: 50 });
    await page.waitForFunction(() => window.__rm && window.__rm.lcp !== null, null, { timeout: 3_000, polling: 50 }).catch(() => {});
    await networkQuiet(net, { quietMs });
    await page.waitForTimeout(settleMs);
  } finally {
    if (trace) traceEvents = await stopTrace(cdp);
  }
  const observed = await readPage(page);
  const bytes = net.totals();
  const out = {
    ttfb: round1(observed.ttfb),
    fcp: round1(observed.fcp),
    lcp: round1(observed.lcp),
    lcpElement: observed.lcpElement,
    fvp: round1(observed.fvp),
    fvpSource: observed.fvpSource,
    domContentLoaded: round1(observed.domContentLoaded),
    ...bytes,
  };
  if (traceEvents) {
    const nav = traceNavigation(traceEvents, { url: page.url() });
    out.traceFcp = round1(nav?.fcp);
    out.traceLcp = round1(nav?.lcp);
    const frames = decodeFrames(screenshotFrames(traceEvents));
    const film = frames && nav ? analyzeFilmstrip(frames, { navStartTs: nav.navStartTs }) : null;
    out.firstVisualChange = film?.firstVisualChange ?? null;
    out.visuallyComplete = film?.visuallyComplete ?? null;
    out.speedIndex = film?.speedIndex ?? null;
    out.filmstrip = film ? { frames: film.frames, reference: film.reference, frameTimes: film.frameTimes } : 'NOT MEASURED: no trace navigation or no JPEG decoder';
  }
  return out;
}

const round1 = (v) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(1)) : null);
const epochNow = (page) => page.evaluate(() => performance.timeOrigin + performance.now());

/* ------------------------------------------------------------------ */
/* One measured task                                                   */
/* ------------------------------------------------------------------ */

/**
 * task: { url, ready?(page), steps: [{ name, run(page) }], screenshot?: path }
 * The context must carry rmInstrument with this task's `result` ({ all, none } regex sources). The
 * LAST step is armed: the result condition is observed from its start. See the header for taskMs.
 */
export async function runTask(page, cdp, task, { timeout = 60_000, settleMs = 400, trace = true } = {}) {
  if (trace) await startTrace(cdp);
  let traceEvents = null;
  const steps = [];
  let epoch0;
  let checkEpoch;
  let lastStepEpoch;
  try {
    const response = await page.goto(task.url, { waitUntil: 'commit', timeout });
    if (!response || response.status() >= 400) throw new Error(`${task.url} answered ${response?.status()}`);
    epoch0 = await page.evaluate(() => performance.timeOrigin);
    if (task.ready) await task.ready(page);
    for (let i = 0; i < task.steps.length; i += 1) {
      const step = task.steps[i];
      const start = await epochNow(page);
      if (i === task.steps.length - 1) {
        await page.evaluate(() => window.__rm.arm());
        lastStepEpoch = start;
      }
      await step.run(page);
      steps.push({ name: step.name, startMs: round1(start - epoch0) });
    }
    if (!task.steps.length) {
      lastStepEpoch = epoch0;
      await page.evaluate(() => window.__rm.arm());
    }
    const handle = await page.waitForFunction(() => (window.__rm && window.__rm.holds() ? performance.timeOrigin + performance.now() : null), null, { timeout, polling: 'raf' });
    checkEpoch = await handle.jsonValue();
    await page.waitForTimeout(settleMs);
  } finally {
    if (trace) traceEvents = await stopTrace(cdp).catch(() => null);
  }
  if (task.screenshot) await page.screenshot({ path: task.screenshot }).catch(() => {});
  const observed = await readPage(page);
  const domEpoch = observed.resultAt ?? checkEpoch;
  const out = {
    textCheckMs: round1(checkEpoch - epoch0),
    domMs: round1(domEpoch - epoch0),
    domSource: observed.resultAt ? 'mutation observer' : 'text check (no mutation seen after arming)',
    steps,
    finalUrl: page.url(),
  };
  let visual = null;
  if (traceEvents) {
    const nav = traceNavigation(traceEvents, { url: task.url });
    const frames = nav ? decodeFrames(screenshotFrames(traceEvents)) : null;
    if (nav && frames) {
      const toTs = (epoch) => nav.navStartTs + (epoch - epoch0) * 1000;
      const frame = firstChangedFrameAfter(frames, toTs(domEpoch));
      if (frame && frame.ts <= toTs(checkEpoch) + 1_000_000) visual = round1((frame.ts - nav.navStartTs) / 1000);
      out.filmstripFrames = frames.length;
      if (process.env.RM_DEBUG) console.error(JSON.stringify({ dom: round1(domEpoch - epoch0), check: round1(checkEpoch - epoch0), frames: frames.map((f, i) => [round1((f.ts - nav.navStartTs) / 1000), i ? Number(frameDiff(f, frames[i - 1]).toFixed(5)) : null]) }));
    }
  }
  out.taskMs = visual ?? out.textCheckMs;
  out.method = visual !== null ? 'filmstrip' : 'text-check';
  const interactions = groupInteractions(observed.events, { since: epoch0 });
  out.interactions = interactions.map((g) => ({ startMs: round1(g.epochStart - epoch0), types: g.types, duration: g.duration }));
  out.maxInteraction = interactions.length ? Math.max(...interactions.map((g) => g.duration)) : null;
  out.firstInput = observed.firstInput ? { name: observed.firstInput.name, duration: observed.firstInput.duration, delay: round1(observed.firstInput.processingStart - observed.firstInput.start) } : null;
  out.lastStepMs = round1(lastStepEpoch - epoch0);
  return out;
}

/* ------------------------------------------------------------------ */
/* CPU by cgroup accounting                                            */
/* ------------------------------------------------------------------ */

/** Candidate counter files of a container, most specific first. */
export function cgroupCandidates(id, root = '/sys/fs/cgroup', procCgroup = null) {
  const list = [];
  if (procCgroup) {
    for (const line of procCgroup.split('\n')) {
      const [, controllers, path] = line.split(':');
      if (path === undefined) continue;
      if (controllers === '') list.push({ path: join(root, path, 'cpu.stat'), version: 2 });
      else if (controllers.split(',').includes('cpuacct')) {
        for (const dir of ['cpuacct', 'cpu,cpuacct', 'cpuacct,cpu']) list.push({ path: join(root, dir, path, 'cpuacct.usage'), version: 1 });
      }
    }
  }
  list.push(
    { path: join(root, 'system.slice', `docker-${id}.scope`, 'cpu.stat'), version: 2 },
    { path: join(root, 'docker', id, 'cpu.stat'), version: 2 },
    { path: join(root, 'cpuacct', 'docker', id, 'cpuacct.usage'), version: 1 },
    { path: join(root, 'cpu,cpuacct', 'docker', id, 'cpuacct.usage'), version: 1 },
    { path: join(root, 'cpuacct', 'system.slice', `docker-${id}.scope`, 'cpuacct.usage'), version: 1 },
    { path: join(root, 'cpu,cpuacct', 'system.slice', `docker-${id}.scope`, 'cpuacct.usage'), version: 1 },
  );
  return list;
}

/** Nanoseconds of CPU in a counter file (v2: cpu.stat usage_usec; v1: cpuacct.usage). */
export function parseCgroupCpu(text, version) {
  if (version === 2) {
    const m = /^usage_usec (\d+)$/m.exec(text);
    if (!m) throw new Error('cpu.stat without usage_usec');
    return Number(m[1]) * 1000;
  }
  const v = Number(text.trim());
  if (!Number.isFinite(v)) throw new Error('cpuacct.usage is not a number');
  return v;
}

/** { id, pid, name } of a container (name or id) through `docker inspect`; null if docker cannot tell. */
export function inspectContainer(nameOrId) {
  try {
    const out = execFileSync('docker', ['inspect', '--format', '{{.Id}} {{.State.Pid}} {{.Name}}', nameOrId], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const [id, pid, name] = out.split(' ');
    return { id, pid: Number(pid), name: name.replace(/^\//, '') };
  } catch {
    return null;
  }
}

/**
 * A reader of the CPU counters of named roles. spec: { role: { id?, name?, path? } }. A 64-hex id is
 * used as is; a name is resolved with docker inspect; `path` overrides the search. Roles whose counter
 * cannot be read are reported with the reason; read() returns null for them.
 */
export function cgroupCpu(spec, { root = '/sys/fs/cgroup' } = {}) {
  const roles = {};
  for (const [role, s] of Object.entries(spec)) {
    const tried = [];
    let found = null;
    let info = null;
    if (s.path) {
      tried.push(s.path);
      if (existsSync(s.path)) found = { path: s.path, version: s.path.endsWith('cpu.stat') ? 2 : 1 };
    } else {
      info = /^[0-9a-f]{64}$/.test(s.id ?? '') ? { id: s.id, pid: 0, name: s.name ?? null } : inspectContainer(s.id ?? s.name);
      if (info) {
        let proc = null;
        try {
          if (info.pid > 0) proc = readFileSync(`/proc/${info.pid}/cgroup`, 'utf8');
        } catch {}
        for (const c of cgroupCandidates(info.id, root, proc)) {
          tried.push(c.path);
          try {
            parseCgroupCpu(readFileSync(c.path, 'utf8'), c.version);
            found = c;
            break;
          } catch {}
        }
      }
    }
    roles[role] = found
      ? { container: info?.name ?? s.name ?? null, id: info?.id ?? s.id ?? null, path: found.path, version: found.version }
      : { container: info?.name ?? s.name ?? null, id: info?.id ?? s.id ?? null, path: null, reason: info || s.path ? `no readable CPU counter under ${root} (tried ${tried.length} paths)` : `container ${s.id ?? s.name} not found (docker inspect)`, tried };
  }
  const available = Object.values(roles).every((r) => r.path);
  return {
    roles,
    available,
    reason: available ? null : Object.entries(roles).filter(([, r]) => !r.path).map(([k, r]) => `${k}: ${r.reason}`).join('; '),
    /** { role: ns | null } */
    read() {
      return Object.fromEntries(Object.entries(roles).map(([k, r]) => {
        if (!r.path) return [k, null];
        try {
          return [k, parseCgroupCpu(readFileSync(r.path, 'utf8'), r.version)];
        } catch {
          return [k, null];
        }
      }));
    },
  };
}

/* ------------------------------------------------------------------ */
/* Environment (recorded with every output)                            */
/* ------------------------------------------------------------------ */

export function gitCommit(cwd) {
  // Inside a container a git worktree's .git may not resolve: the run script passes the commit.
  if (process.env.LUXEL_COMMIT) return { commit: process.env.LUXEL_COMMIT, dirty: process.env.LUXEL_DIRTY === '1' };
  try {
    return { commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim(), dirty: execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd, encoding: 'utf8' }).trim().length > 0 };
  } catch {
    return { commit: null, dirty: null };
  }
}

/** CSV text from rows (arrays). */
export function toCsv(rows) {
  return `${rows.map((row) => row.map((v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v)).join(',')).join('\n')}\n`;
}
