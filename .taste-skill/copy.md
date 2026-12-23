# Copy notes: Kova AI

## Fact sheet
- What it is: A self-hosted trading research terminal: ask in plain English, backtest the idea, and see the source, bars, fills and fees behind every result.
- Category: AI trading research desk
- For whom: Independent traders and quant researchers who run their own machine and want to check the evidence behind a strategy.
- Not for: Anyone looking for a signal service, managed fund or guaranteed returns.
- Instead today: Notebook scripts, a charting terminal and a broker tab that never show the same fills and fees in one place.
- True difference: Every backtest, chart and journal entry shows its source, bars, fills and fees; 478 alphas, 26 data sources and 13 backtest engines run locally.
- Numbers: 478 alphas, 26 data sources, 13 backtest engines plus an options portfolio engine, 31 workflow templates, 20 broker connectors, 84 MCP tools, 11 UI languages.
- People: none
- Odd true details: Paper and shadow accounts never send broker orders; live trading is opt-in, mandate-gated and kill-switch protected; the API runs on localhost.
- Offer: Open source under MIT; clone it, add a model provider key and keep your data.
- Products: none
- Assumed: none

Asks:
- Launch the agent -> none: opens the app at /app, a client-side route outside this static page
- Read the docs -> #cta : show
- See the live chart -> #top : show

## Voice card
Register: Plain, dry, specific: a desk note from someone who has already run the backtest.
Hero form: Two-line claim beside a live chart artifact.
Admission: Live trading is opt-in and gated; paper and shadow accounts never send broker orders.
Enemy: Black-box signals and backtests that hide their bars, fills and fees.
Customer words: backtest, alpha, decay horizon, warm-up, fills, fees, source, paper trading, broker connector, MCP tools.
Pairs: Ask in plain English / Backtest the idea
Person: Second person, present tense; the reader runs the machine.
Humour: None; the numbers carry the tone.
House words: source, bars, fills, fees, horizon, warm-up, paper, shadow, self-hosted.
Never: unlock, seamless, powerful, leverage, AI-powered, guaranteed returns, financial advice.
Five seconds: A trader sees a live chart with its source and a claim that every result shows its bars, fills and fees.

## Story
Shape: claim-proofs — the hero makes the claim over a live chart; the library, coverage and FAQ prove it; the close asks.
Thread: The live SPY quote and the 478-alpha library: one source, bars, fills and fees that come back in the hero chart, the ridge atlas and the coverage matrix.
Turn: #evidence | reveal | the hero's plain-English claim becomes a measured ridge atlas of decay and warm-up | axis: plain English → backtest
Bookend: The close returns to the hero's market question and adds the default: paper first, live trading opt-in.
Spine:
- H1: Ask in plain English Backtest the idea | beat: claim | section: #top
- Every alpha has a horizon | beat: mechanism | section: #evidence | joins the previous by: which means
- Know which source covers each market | beat: proof | section: #ground | joins the previous by: so
- 31 workflows, each with its own specialists | section: #desk | joins the previous by: then
- See the payoff before you buy | section: #options | joins the previous by: then
- See what is already on disk | section: #clean | joins the previous by: then
- Run Kova on your machine | section: #open | joins the previous by: then
- Know what runs and what it costs | beat: objection | section: #faq | joins the previous by: so
- Close: Start with a market question | beat: ask | section: #cta

## Draft
H1: Ask in plain English Backtest the idea
Lead: Every backtest, chart and journal entry shows its source, bars, fills and fees.
Button: Launch the agent

H2: Every alpha has a horizon
Lead: Each alpha is a rule with a clock: a decay horizon and a warm-up.

H2: Know which source covers each market
Lead: See which sources cover each market and which universes can run now.

H2: 31 workflows, each with its own specialists
Lead: Pick a workflow, inspect its topology, and see the specialist roles it can call.

H2: See the payoff before you buy
Lead: Pick a preset to see the expiry payoff, portfolio Greeks and Spot × IV grid from the backend.

H2: See what is already on disk
Lead: Read from the local endpoints on this machine; connect a broker or import a CSV to populate them.

H2: Run Kova on your machine
Lead: Kova is open source under MIT; clone it, add a model provider key and keep your data.

H2: Know what runs and what it costs
Lead: Answers on live trading, local data, markets, licensing and pricing.

H2: Start with a market question
Lead: Research and paper by default; live trading is opt-in, mandate-gated and kill-switch protected.
Button: Launch the agent
Button: Read the docs

## Signature
Signature: #evidence | Every alpha has a horizon: a ridge atlas of decay and warm-up across five zoo families | SVG ridge chart on a log scale with a stat rail, inspector with decay axis, composition band and browse ledger, driven by live alpha metadata

## Client must supply
- none
