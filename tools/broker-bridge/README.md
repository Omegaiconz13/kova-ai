# Broker bridge

A small local Node server that puts the [LuxAlgo broker SDK](https://github.com/LuxAlgo/broker-sdk)
(MIT) between the Kova AI journal and your broker accounts.

The SDK signs requests with `node:crypto` and brokers block browser calls, so it
cannot run in the page. This server does one job: take a broker id and its
read-only keys, call `fetchSnapshot()`, and return accounts, positions and
executions. It never places an order, never writes a key to disk, and never
logs one.

## Run

```shell
cd tools/broker-bridge
npm install
npm start          # http://127.0.0.1:8898
```

Then open **Trade Journal**, press **Sync Broker**, pick a broker and paste
read-only keys.

## Endpoints

| Method | Path | Body | Answer |
| --- | --- | --- | --- |
| `GET` | `/health` | — | `{ ok, service, brokers }` |
| `GET` | `/brokers` | — | every supported broker with its credential fields |
| `POST` | `/sync` | `{ broker, credentials, statementTimeZone?, historySince? }` | normalized accounts, positions and trades |

Only loopback origins are allowed. A request with any other `Origin` is
rejected with `403 forbidden_origin`, not just hidden by CORS. The call is
read-only by construction: the bridge imports `connect` from the SDK root, not
`connectTrading` from `@luxalgo/broker-sdk/orders`.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `KOVA_BROKER_BRIDGE_PORT` | `8898` | port to listen on |
| `KOVA_BROKER_BRIDGE_HOST` | `127.0.0.1` | interface to bind |
| `KOVA_BROKER_BRIDGE_TIMEOUT_MS` | `45000` | broker call timeout in milliseconds |

The page reads the URL from `VITE_BROKER_BRIDGE_URL` and falls back to
`http://127.0.0.1:8898`.

## What the page does with the answer

Fills are paired per symbol first-in-first-out into closed round trips. Each
round trip becomes one journal trade with a stable `externalId`, so a second
sync never adds the same trade twice. Fills that still belong to an open
position stay out of the journal, and the modal reports how many they are.
Balances and open positions are kept in local storage and shown on
**Account holdings**.
