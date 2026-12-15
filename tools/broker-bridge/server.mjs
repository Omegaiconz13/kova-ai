// Kova AI broker bridge.
//
// The LuxAlgo broker SDK signs requests with node:crypto and every broker's API
// blocks browser calls with CORS. So the SDK runs here, on the user's own
// machine, and the browser only ever talks to this loopback server.
//
// Read-only by design: this bridge calls fetchSnapshot() and nothing else.
// It stores nothing. Credentials arrive in the request body, live in memory for
// that one call, and are never written to disk or to the log.
//
//   npm install
//   npm start                      # http://127.0.0.1:8898
//
// Environment:
//   KOVA_BROKER_BRIDGE_PORT   default 8898
//   KOVA_BROKER_BRIDGE_HOST   default 127.0.0.1

import { createServer } from "node:http";
import {
  BrokerAuthError,
  BrokerRequestError,
  MissingCredentialsError,
  UnsupportedCapabilityError,
  connect,
  listBrokers,
} from "@luxalgo/broker-sdk";

const PORT = Number.parseInt(process.env.KOVA_BROKER_BRIDGE_PORT ?? "8898", 10);
const HOST = process.env.KOVA_BROKER_BRIDGE_HOST ?? "127.0.0.1";
const MAX_BODY_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = (() => {
  const value = Number.parseInt(process.env.KOVA_BROKER_BRIDGE_TIMEOUT_MS ?? "45000", 10);
  return Number.isFinite(value) && value > 0 ? value : 45_000;
})();

const LOG_PREFIX = "[broker-bridge]";

function log(message) {
  console.log(`${LOG_PREFIX} ${message}`);
}

/** Allow only local app origins. A remote page cannot reach a loopback server anyway. */
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function isAllowedOrigin(origin) {
  return typeof origin === "string" && LOCAL_ORIGIN.test(origin);
}

function corsHeaders(origin) {
  const allowed = isAllowedOrigin(origin);
  return {
    "access-control-allow-origin": allowed ? origin : "http://localhost:5899",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
    vary: "origin",
  };
}

function send(res, status, body, origin) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    ...corsHeaders(origin),
  });
  res.end(payload);
}

/** Remove any credential value that a broker error message may echo back. */
function scrub(message, credentials) {
  let text = String(message ?? "");
  for (const value of Object.values(credentials ?? {})) {
    if (typeof value === "string" && value.length >= 6) {
      text = text.split(value).join("[redacted]");
    }
  }
  return text;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        reject(Object.assign(new Error("Request body is too large."), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function fail(res, status, code, message, origin, extra) {
  send(res, status, { error: { code, message, ...extra } }, origin);
}

function brokersPayload() {
  return listBrokers().map((broker) => ({
    id: broker.id,
    displayName: broker.displayName,
    supportsBars: broker.supportsBars,
    readOnlySetup: broker.readOnlySetup,
    credentials: broker.credentials.map((field) => ({
      key: field.key,
      label: field.label,
      secret: field.secret,
    })),
  }));
}

async function handleSync(req, res, origin) {
  let body;
  try {
    body = JSON.parse((await readBody(req)) || "{}");
  } catch (error) {
    const status = error?.status ?? 400;
    fail(res, status, status === 413 ? "body_too_large" : "bad_json", status === 413 ? "Request body is too large." : "Send a JSON body.", origin);
    return;
  }

  const brokerId = typeof body.broker === "string" ? body.broker.trim() : "";
  const known = listBrokers().find((broker) => broker.id === brokerId);
  if (!known) {
    fail(res, 400, "unknown_broker", `Unknown broker "${brokerId}". Call GET /brokers for the current list.`, origin);
    return;
  }

  const incoming = body.credentials && typeof body.credentials === "object" ? body.credentials : {};
  const credentials = {};
  const missing = [];
  for (const field of known.credentials) {
    const value = incoming[field.key];
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) {
      if (incoming[field.key] === undefined) missing.push(field.label);
      continue;
    }
    credentials[field.key] = text;
  }
  if (missing.length) {
    fail(res, 400, "missing_credentials", `Missing ${missing.join(", ")}.`, origin, { missing });
    return;
  }

  const connectionOptions = { broker: known.id, credentials };
  if (typeof body.statementTimeZone === "string" && body.statementTimeZone) {
    connectionOptions.statementTimeZone = body.statementTimeZone;
  }
  if (typeof body.historySince === "string" && body.historySince) {
    connectionOptions.historySince = body.historySince;
  }

  // fetchSnapshot() has no abort signal, so race it against a timer. The
  // broker call may keep running in the background, but the page gets a clear
  // 504 instead of waiting forever.
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error("The broker did not answer in time."), { name: "TimeoutError" }));
    }, FETCH_TIMEOUT_MS);
  });
  try {
    const connection = connect(connectionOptions);
    const snapshot = await Promise.race([connection.fetchSnapshot(), timeout]);
    const trades = snapshot.accounts.reduce((sum, account) => sum + account.trades.length, 0);
    log(`synced ${known.id}: ${snapshot.accounts.length} account(s), ${trades} trade(s)`);
    send(
      res,
      200,
      {
        broker: known.id,
        displayName: known.displayName,
        fetchedAt: snapshot.fetchedAt,
        accounts: snapshot.accounts,
      },
      origin,
    );
  } catch (error) {
    const message = scrub(error?.message ?? "The broker call failed.", credentials);
    if (error?.name === "TimeoutError") {
      fail(res, 504, "timeout", `The broker did not answer within ${FETCH_TIMEOUT_MS / 1000} seconds.`, origin);
      return;
    }
    if (error instanceof MissingCredentialsError) {
      fail(res, 400, "missing_credentials", message, origin);
      return;
    }
    if (error instanceof BrokerAuthError) {
      fail(res, 401, "auth_failed", message, origin);
      return;
    }
    if (error instanceof UnsupportedCapabilityError) {
      fail(res, 422, "unsupported", message, origin);
      return;
    }
    if (error instanceof BrokerRequestError) {
      fail(res, 502, "broker_rejected", message, origin);
      return;
    }
    fail(res, 500, "bridge_error", message, origin);
    log(`sync failed for ${known.id}: ${error?.name ?? "Error"}`);
  } finally {
    clearTimeout(timer);
  }
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? HOST}`);

  // CORS alone only stops a browser from reading the answer. Reject a foreign
  // origin outright so a simple cross-site POST cannot reach the broker either.
  if (origin !== undefined && !isAllowedOrigin(origin)) {
    fail(res, 403, "forbidden_origin", "This bridge only accepts requests from the local Kova AI app.", origin);
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders(origin));
    res.end();
    return;
  }

  try {
    if (req.method === "GET" && url.pathname === "/health") {
      send(res, 200, { ok: true, service: "kova-broker-bridge", brokers: listBrokers().length }, origin);
      return;
    }
    if (req.method === "GET" && url.pathname === "/brokers") {
      send(res, 200, { brokers: brokersPayload() }, origin);
      return;
    }
    if (req.method === "POST" && url.pathname === "/sync") {
      await handleSync(req, res, origin);
      return;
    }
    fail(res, 404, "not_found", "Use GET /health, GET /brokers or POST /sync.", origin);
  } catch (error) {
    fail(res, 500, "bridge_error", scrub(error?.message ?? "Unexpected bridge error.", null), origin);
  }
});

server.listen(PORT, HOST, () => {
  log(`listening on http://${HOST}:${PORT} with ${listBrokers().length} brokers`);
});
