<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/public/brand/kova-ai-icon-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="frontend/public/brand/kova-ai-icon.svg">
    <img src="frontend/public/brand/kova-ai-icon-dark.svg" width="104" alt="Kova AI logo">
  </picture>
</p>

<h1 align="center">Kova AI</h1>

<p align="center">
  <b>Turn market hunches into tested strategies.</b><br>
  An autonomous trading copilot for research, backtesting, charting, trade journaling and paper trading.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat&logo=python&logoColor=white" alt="Python 3.11+">
  <img src="https://img.shields.io/badge/Backend-FastAPI-009688?style=flat" alt="FastAPI">
  <img src="https://img.shields.io/badge/Frontend-React%2019%20%2B%20TypeScript-61DAFB?style=flat&logo=react&logoColor=white" alt="React 19 + TypeScript">
  <img src="https://img.shields.io/badge/Build-Vite%208-646CFF?style=flat&logo=vite&logoColor=white" alt="Vite">
  <img src="https://img.shields.io/badge/License-MIT-yellow?style=flat" alt="License MIT">
</p>

<p align="center">
  <a href="#-quick-start">Quick Start</a> &nbsp;&middot;&nbsp;
  <a href="#-what-is-kova-ai">Overview</a> &nbsp;&middot;&nbsp;
  <a href="#-features">Features</a> &nbsp;&middot;&nbsp;
  <a href="#-workspace-routes">Routes</a> &nbsp;&middot;&nbsp;
  <a href="#-architecture">Architecture</a> &nbsp;&middot;&nbsp;
  <a href="#-configuration">Configuration</a> &nbsp;&middot;&nbsp;
  <a href="#-api-cli--mcp">API / CLI / MCP</a> &nbsp;&middot;&nbsp;
  <a href="#-license--attribution">License</a>
</p>

---

## 💡 What Is Kova AI?

Kova AI is a self-hosted trading research terminal. Ask a question in plain English and Kova AI turns it into a grounded answer: a backtest, a research report, a chart review, a trade-journal diagnosis or a paper-trading plan. Every data source, bar, fill and metric stays open to inspection.

Kova AI is a fork of [Vibe-Trading](https://github.com/HKUDS/Vibe-Trading) by HKUDS. It keeps the upstream research engine, backtests, CLI, API server and MCP server, and adds a Kova-branded web terminal, a market chart workspace, a trade journal, an edge lab and a local broker bridge.

> Research and paper trading only. Live orders stay behind your mandate and kill switch. Nothing in this repository is financial advice.

## ✨ Features

### 🤖 AI research agent
- **Natural-language chat** at `/app`: ask for market research, filings, backtests, comparisons or trade reviews. Tool calls, sources and costs stay visible.
- **Multi-agent Desk** at `/desk`: build a research team on a canvas, assign specialist roles and review the chair's final decision with the evidence behind it.
- **Projects, reports and research lab**: save hypotheses, notes and strategies in `/projects`, read generated reports in `/reports`, run controlled experiments in `/research-lab`, browse factor libraries in `/alpha-zoo` and test options or correlation ideas in `/options` and `/correlation`.
- **Automations** at `/scheduled`: schedule recurring research, paper-account settlement and thesis reviews while the server is online.

### 📈 Markets and charts
- **Kova chart workspace** at `/charts`: a Vela-based charting shell with a pinned far-right icon rail, one active side drawer at a time, and multiple chart tabs that keep their own indicators and drawings.
- **One unified right panel**: Watchlist, Alerts, Order Panel, Order Book & Trades, Journal, Economic Calendar, Pine Script editor, Tables, Trading panel, Object tree and Data window can never be open together.
- **Pine Script editor**: docked editor with a default width of 420 px, resizable, with Run, Copy, Save, Reset, Maximize and Close actions.
- **Watchlist rail**: live crypto quotes, delayed or supplied stock and FX quotes, sparklines, gainers/losers filters, display and column controls, and a symbol detail card. Every catalog symbol shows its real instrument icon (coin, company logo, currency-pair flags or bullion).
- **Paper Order Panel**: local paper account selection, Lots / Units / USD / % Equity / Risk sizing, quick-size presets and SL/TP percent helpers. Orders write to the local paper account and trade journal; no order is sent to a broker.
- **Economic Calendar**: week view with a Holidays tab, event counts, country flags and filters.
- **Data**: crypto bars stream from Binance; stocks, FX and commodities load from the local backend through the `lse-data` routes when `LSE_API_KEY` is set. Backtests support 26 market-data sources.

### 📓 Trade journal and broker sync
- **Trade Journal** at `/journal`: log or import trades from CSV or broker exports, review P&L by day, win rate, expectancy, long/short results and an edge score.
- **Broker sync**: connect read-only broker accounts through the local [broker bridge](tools/broker-bridge/README.md). Fills pair into round trips, duplicate imports are ignored by stable external IDs, and balances and open positions stay in local storage. Keys are never written to disk or logged.
- **Account holdings**: `/portfolio` shows read-only broker snapshots alongside the rest of the portfolio workspace.

### 🧪 Edge Lab and paper trading
- **Edge Lab** at `/edge-lab`: run edge diagnostics on imported CSV or gateway bars, and simulate prop-firm rules with configurable drawdown, daily loss limits and payout targets in a Web Worker.
- **Paper and shadow accounts** at `/paper-trading`: forward-test strategies with daily settlement and compare rule-based replays against your own journal.
- **Portfolio** at `/portfolio`: inspect holdings, allocation changes and read-only broker accounts.

## 🚀 Quick Start

### Requirements
- Python 3.11–3.14
- Node.js 22.22+ and npm
- A model provider API key (Gemini, OpenRouter, OpenAI, Anthropic, DeepSeek, Copilot and others are supported in `agent/.env.example`)

### 1. Clone and configure

```bash
git clone https://github.com/Omegaiconz13/kova-ai.git
cd kova-ai
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
cp agent/.env.example agent/.env
```

Open `agent/.env`, choose one provider block and set its API key. For the default Gemini setup:

```dotenv
LANGCHAIN_PROVIDER=gemini
LANGCHAIN_MODEL_NAME=models/gemini-3.1-flash-lite
GEMINI_API_KEY=your_key_here
```

Optional for stock, FX and commodity charts:

```dotenv
LSE_API_KEY=your_lse_data_key_here
```

`agent/.env` is ignored by git. Never commit keys.

### 2. Start the backend and frontend

The fastest way starts both servers and waits for them:

```bash
./scripts/dev up
```

- Web UI: <http://localhost:5899>
- API: <http://127.0.0.1:8899> (interactive docs at <http://127.0.0.1:8899/docs>)

Useful development commands:

```bash
./scripts/dev status      # show process state and URLs
./scripts/dev logs        # tail backend and frontend logs
./scripts/dev restart     # restart both services
./scripts/dev stop        # stop both services
```

Or run each service in its own terminal:

```bash
# Backend (from the repository root, with the virtualenv active)
vibe-trading serve --host 127.0.0.1 --port 8899

# Frontend
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5899
```

The Vite dev server proxies the API routes to `http://127.0.0.1:8899` by default.

### 3. Optional: start the broker bridge

The broker bridge lets the trade journal pull read-only accounts, positions and fills from supported brokers:

```bash
cd tools/broker-bridge
npm install
npm start          # http://127.0.0.1:8898
```

Then open **Trade Journal → Sync Broker**. See [tools/broker-bridge/README.md](tools/broker-bridge/README.md) for the endpoints and security rules.

### Docker

Docker can serve the built frontend and the API together on port `8899`:

```bash
cp agent/.env.example agent/.env
# Set your provider and API key in agent/.env.
docker compose up --build
```

Open <http://localhost:8899>.

## 🗺 Workspace Routes

| Route | Page |
|---|---|
| `/` | Public landing page |
| `/app` | AI agent chat |
| `/charts` | Markets and chart workspace (watchlist, alerts, order panel, order book, calendar, journal, Pine editor, data window) |
| `/paper-trading` | Paper and shadow accounts |
| `/portfolio` | Portfolio and read-only broker account holdings |
| `/journal` | Trade journal, CSV import, broker sync and edge analytics |
| `/edge-lab` | Edge diagnostics and prop-firm simulator |
| `/desk` | Multi-agent research Desk and workflow editor |
| `/desk/edit`, `/desk/runs/:runId` | Desk workflow editor and run detail |
| `/reports`, `/projects`, `/projects/:projectId` | Saved reports and research projects |
| `/research-lab` | Research Lab experiments |
| `/alpha-zoo` | Factor and alpha libraries |
| `/options` | Options Lab |
| `/correlation` | Cross-market correlation analysis |
| `/scheduled` | Automations and scheduled research |
| `/runs/:runId`, `/compare` | Backtest run detail and comparison |
| `/runtime`, `/settings` | Runtime status and settings |

A run detail page is also available at `/runs/:runId`.

## 🧱 Architecture

```
kova-ai/
├── frontend/                  # React 19 + TypeScript + Vite + Tailwind web terminal
│   ├── public/
│   │   ├── brand/             # Kova AI logo marks
│   │   └── symbol-icons/      # Local instrument icons for the chart shell and watchlist
│   └── src/
│       ├── pages/             # Landing, Agent, Charts, Journal, Edge Lab, Desk, Portfolio, ...
│       ├── components/        # Charts (Vela workspace, Pine editor), journal, layout, chat
│       ├── lib/               # API client, Vela dashboard panels, market data, journal and edge logic
│       ├── i18n/              # UI translations
│       └── stores/            # Agent and app state
├── agent/                     # Python backend, CLI, MCP server and agent runtime
│   ├── api_server.py          # FastAPI app (chat, backtests, portfolio, options, markets, journal, ...)
│   ├── cli/                   # `vibe-trading` CLI commands
│   ├── backtest/              # Backtest engines, metrics, loaders (26 data sources incl. LSE)
│   └── src/
│       ├── api/               # Route modules: markets_routes, journal_routes, settings, alpha, ...
│       ├── core/              # Agent loop, skills, memory, tool registry
│       ├── data_gateway/      # Local market-data gateway with caching and source fallback
│       ├── providers/         # Model provider adapters
│       └── tools/             # Agent tools (market data, backtest, broker, ...)
├── tools/broker-bridge/       # Local Node server for read-only broker snapshots (port 8898)
├── guides/                    # Detailed guides (CLI, API, MCP, portfolio, research, capabilities)
├── docs/                      # Extended documentation
├── wiki/                      # Documentation site content
└── scripts/dev                # Start, stop, restart and inspect backend + frontend
```

### Kova additions on top of upstream
- **Kova web terminal**: a dark black / red (`#E50914`) / ice blue (`#38BDF8`) interface with the public landing page at `/`.
- **Markets workspace** (`/charts`): Vela chart shell, single active right-panel store, docked Pine editor, chart tabs, upgraded watchlist, alerts, order panel, order book, journal and calendar rails, real instrument icons and a local paper-trading flow.
- **Trade Journal** (`/journal`): local journal storage, CSV import, broker sync, edge score, daily summaries and reflection prompts.
- **Edge Lab** (`/edge-lab`): statistical edge diagnostics on OHLC bars and a prop-firm rules simulator running in a Web Worker.
- **Broker bridge** (`tools/broker-bridge`): read-only broker snapshots from the LuxAlgo broker SDK.
- **Backend additions**: `LSE Data` market loader and provider, `/api/markets/{bars,quote,quotes}` routes for chart data, `/api/journal/broker/{brokers,sync}` routes and related settings.

<!-- BEGIN GENERATED broker-capability-matrix -->

### Broker support at a glance

<details>
<summary>Compare read-only, paper and live support by broker</summary>

**Read** means a dedicated read-only profile. **Sim** means paper orders through a broker sandbox or local simulation. **Live** means live orders under a mandate.

Yes indicates a declared capability. A dash means no matching profile is declared.

| Broker | Read | Sim | Live |
| --- | :---: | :---: | :---: |
| alpaca | Yes | Yes | Yes |
| binance | Yes | Yes | Yes |
| dhan | Yes | Yes | — |
| etoro | Yes | Yes | Yes |
| futu | Yes | Yes | Yes |
| ibkr | Yes | — | — |
| kis | Yes | Yes | — |
| longbridge | Yes | Yes | — |
| mstock | Yes | — | — |
| mt5 | Yes | Yes | Yes |
| okx | Yes | Yes | Yes |
| openalgo | Yes | — | — |
| robinhood | Yes | — | Yes |
| scalable | Yes | — | — |
| shoonya | Yes | Yes | — |
| tiger | Yes | Yes | Yes |
| toss | Yes | — | — |
| trading212 | Yes | — | — |
| upbit | Yes | Yes | — |
| zerodha | Yes | Yes | — |

</details>

[Full permissions by profile](guides/portfolio-and-brokers.md#full-broker-permissions)

<!-- END GENERATED broker-capability-matrix -->

See [guides/capabilities.md](guides/capabilities.md), [guides/cli-and-api.md](guides/cli-and-api.md), [guides/mcp.md](guides/mcp.md) and [guides/portfolio-and-brokers.md](guides/portfolio-and-brokers.md) for the full upstream reference.

## ⚙️ Configuration

All backend settings live in `agent/.env` and are validated by `agent/src/config/env_schema.py`. Key variables:

| Variable | Default | Purpose |
|---|---|---|
| `LANGCHAIN_PROVIDER` | `openrouter` | Model provider: `gemini`, `openrouter`, `openai`, `anthropic`, `deepseek`, `copilot`, `claude-cli`, ... |
| `LANGCHAIN_MODEL_NAME` | provider-specific | Model name passed to the provider |
| `<PROVIDER>_API_KEY` | — | Key for the selected provider (for example `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`) |
| `LSE_API_KEY` | — | London Strategic Edge Data 3.0 key for `source="lse"` backtests and the stock/FX/commodity chart feed |
| `API_AUTH_KEY` | — | Optional bearer key for authenticated API clients; loopback-bound servers reject remote peers by default |
| `VITE_API_URL` | `http://127.0.0.1:8899` | Backend target for the Vite dev proxy |
| `VITE_BROKER_BRIDGE_URL` | `http://127.0.0.1:8898` | Broker bridge URL used by the trade journal |

The full example with every provider block is in [agent/.env.example](agent/.env.example). Runtime data (sessions, runs, memory) is stored under the user runtime directory by default.

## 🔌 API, CLI & MCP

### HTTP API
Start the backend, then inspect <http://127.0.0.1:8899/docs>. Common endpoint groups:

| Area | Example endpoint |
|---|---|
| Health and live state | `GET /live` |
| Chat sessions | `POST /sessions`, `POST /sessions/{id}/messages`, `GET /sessions/{id}/events` |
| Runs and backtests | `GET /runs`, `GET /runs/{run_id}` |
| Chart market data (Kova) | `GET /api/markets/bars`, `GET /api/markets/quote`, `GET /api/markets/quotes` |
| Broker sync (Kova) | `GET /api/journal/broker/brokers`, `POST /api/journal/broker/sync` |
| Settings and data sources | `/settings/llm`, `/settings/data-sources` |

Authenticated clients send their key in `Authorization: Bearer <key>`. See [guides/cli-and-api.md](guides/cli-and-api.md).

### CLI
The Python package keeps the upstream CLI entry point name, `vibe-trading`:

```bash
vibe-trading init               # provider and runtime setup
vibe-trading                    # interactive research terminal
vibe-trading serve --port 8899  # API server
vibe-trading alpha list         # browse factor libraries
vibe-trading project list       # list research projects
```

Inside the interactive terminal, use `/help` for commands such as `/model`, `/history`, `/show <run-id>` and `/pine <run-id>`.

### MCP server
MCP clients can launch the server over stdio:

```json
{
  "mcpServers": {
    "kova-ai": { "command": "vibe-trading-mcp" }
  }
}
```

See [guides/mcp.md](guides/mcp.md) for client-specific configuration.

## 🧪 Development Checks

```bash
# Frontend typecheck and production build
cd frontend && npm run build

# Frontend tests
cd frontend && npm run test:run

# Backend syntax check
python -m py_compile agent/api_server.py agent/mcp_server.py

# Focused backend tests
python -m pytest agent/tests/test_loader_contract.py agent/tests/test_settings_api.py
```

## 🛡️ Safety & Privacy
- **Research and paper trading only.** Live trading is opt-in, must stay within your mandate limits and can be halted by the kill switch.
- **Broker bridge is read-only.** It imports only snapshot APIs, allows loopback origins only, and never stores or logs broker keys.
- **Secrets stay local.** Keep API keys in `agent/.env` or your shell environment; do not commit them. Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## 📄 License & Attribution

Kova AI is released under the [MIT License](LICENSE).

It is built on [Vibe-Trading](https://github.com/HKUDS/Vibe-Trading) by HKUDS contributors. Upstream copyright, NOTICE files, third-party licenses and attributions remain in effect; see [NOTICE](NOTICE) and the license files in the relevant subdirectories. The repository periodically merges upstream `Vibe-Trading` updates into Kova AI.
