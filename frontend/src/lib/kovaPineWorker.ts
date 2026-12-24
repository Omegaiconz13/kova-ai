/**
 * Kova wrapper around `@luxalgo/vela-pinets`' `PineWorkerEngine`.
 *
 * - Runs Pine Script in the official Web Worker engine (off the main thread).
 * - Publishes `indicator()` / `strategy()` declaration props so strategies get
 *   Vela's Properties tab and indicators keep their Inputs dialog.
 * - Bridges the worker's `console` calls (used by PineTS `log.info/warning/error`)
 *   to the Pine editor Logs drawer over a BroadcastChannel.
 * - Tracks the engine that ran last so the chart host can terminate a runaway
 *   worker on timeout/abort and swap in a fresh engine.
 */

import type { ScriptingEngine } from "@luxalgo/vela/plugin";

const LOG_CHANNEL = "kova-pine-logs";
const WORKER_MARKER = "src/pinets-worker/PineWorkerEngine.ts";

type PineWorkerEngineCtor = new (options?: Record<string, unknown>) => ScriptingEngine & {
  terminate: () => void;
};

type PineEngineLike = ScriptingEngine & { terminate: () => void; };

function readBlobSync(url: string): string {
  const request = new XMLHttpRequest();
  request.open("GET", url, false);
  request.send();
  return request.responseText;
}

function buildLogWrappedWorker(originalSource: string): string {
  return `/* Kova Pine worker log bridge */
(function () {
  var channel = null;
  try {
    if (typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel(${JSON.stringify(LOG_CHANNEL)});
  } catch (e) { channel = null; }
  var format = function (args) {
    var out = [];
    for (var i = 0; i < args.length; i += 1) {
      var value = args[i];
      if (typeof value === "string") { out.push(value); continue; }
      try { out.push(JSON.stringify(value)); } catch (e) { out.push(String(value)); }
    }
    return out.join(" ");
  };
  var send = function (level, args) {
    if (!channel) return;
    try {
      channel.postMessage({ __kovaPineLog: true, level: level, text: format(args), time: Date.now() });
    } catch (e) { /* logging must never break the script */ }
  };
  console.log = function () { send("info", arguments); };
  console.warn = function () { send("warning", arguments); };
  console.error = function () { send("error", arguments); };
})();
${originalSource}
`;
}

let bridgeInstalled = false;

/**
 * Patch `URL.createObjectURL` once so the Blob that `PineWorkerEngine` builds
 * for its inlined worker gets a tiny `console.*` -> BroadcastChannel wrapper.
 * Only blobs that look like the Pine worker are touched.
 */
function installWorkerLogBridge(): void {
  if (bridgeInstalled || typeof URL === "undefined" || typeof Blob === "undefined") return;
  bridgeInstalled = true;
  const originalCreate = URL.createObjectURL.bind(URL);
  const originalRevoke = URL.revokeObjectURL.bind(URL);
  try {
    URL.createObjectURL = (object: Blob | MediaSource): string => {
      if (!(object instanceof Blob)) return originalCreate(object);
      let originalUrl: string | null = null;
      try {
        originalUrl = originalCreate(object);
        const text = readBlobSync(originalUrl);
        if (!text.includes(WORKER_MARKER) && !text.includes("fetchFootprintsResult")) {
          return originalUrl;
        }
        const wrapped = new Blob([buildLogWrappedWorker(text)], { type: "application/javascript" });
        const wrappedUrl = originalCreate(wrapped);
        try {
          originalRevoke(originalUrl);
        } catch {
          /* ignore */
        }
        originalUrl = null;
        return wrappedUrl;
      } catch {
        if (originalUrl) return originalUrl;
        return originalCreate(object);
      }
    };
  } catch {
    /* keep the native implementation if the browser locks it */
  }
}

export type KovaPineEngineOptions = {
  /** Host-level declaration prop defaults applied beneath source values. */
  defaultProps?: Record<string, unknown>;
};

export type TrackedPineEngineFactory = {
  make: () => PineEngineLike;
  /** Track the engine registered on one chart so cancellation is per-cell. */
  trackChart: (chart: unknown) => void;
  /** Terminate the engine registered on `chart` (or the last active one) and register a fresh one. */
  cancelActive: (
    chart?: { registerEngine?: (language: string, engine: ScriptingEngine) => unknown },
  ) => boolean;
  active: () => PineEngineLike | null;
};

/**
 * Create an instrumented `PineWorkerEngine` factory for the Vela workspace and
 * host-run scripts.
 */
export function createKovaPineEngineFactory(
  PineWorkerEngine: PineWorkerEngineCtor,
  options: KovaPineEngineOptions = {},
): TrackedPineEngineFactory {
  installWorkerLogBridge();
  const tracked = new Set<PineEngineLike>();
  const engineByChart = new WeakMap<object, PineEngineLike>();
  const trackedCharts = new WeakSet<object>();
  let active: PineEngineLike | null = null;

  const trackChart = (chart: unknown) => {
    if (!chart || typeof chart !== "object") return;
    const target = chart as {
      registerEngine?: (language: string, engine: ScriptingEngine) => unknown;
    };
    if (typeof target.registerEngine !== "function" || trackedCharts.has(target)) return;
    trackedCharts.add(target);
    const original = target.registerEngine.bind(target);
    target.registerEngine = (language: string, engine: ScriptingEngine) => {
      if (language === "pine") engineByChart.set(target, engine as PineEngineLike);
      return original(language, engine);
    };
  };

  const make = () => {
    const engine = new PineWorkerEngine({
      // Only strategy() scripts publish declaration props (Properties tab);
      // indicators keep the inputs-only settings dialog.
      props: "strategy",
      defaultProps: options.defaultProps ?? {
        initial_capital: 10000,
        commission_value: 0.05,
      },
    });
    tracked.add(engine);
    const originalPrepare = engine.prepare.bind(engine);
    engine.prepare = (source: string, instanceId: string) => {
      active = engine;
      return originalPrepare(source, instanceId);
    };
    const originalExecute = engine.execute.bind(engine);
    engine.execute = (req, handlers) => {
      active = engine;
      return originalExecute(req, handlers);
    };
    return engine;
  };

  const cancelActive = (
    chart?: { registerEngine?: (language: string, engine: ScriptingEngine) => unknown },
  ) => {
    trackChart(chart);
    const target = (chart ? engineByChart.get(chart) : undefined) ?? active;
    if (!target) return false;
    try {
      target.terminate();
    } catch {
      /* worker already stopped */
    }
    tracked.delete(target);
    if (active === target) active = null;
    if (chart) engineByChart.delete(chart);
    try {
      const fresh = make();
      chart?.registerEngine?.("pine", fresh);
      if (chart) engineByChart.set(chart, fresh);
    } catch {
      /* chart may already be destroyed */
    }
    return true;
  };

  return {
    make,
    trackChart,
    cancelActive,
    active: () => active,
  };
}
