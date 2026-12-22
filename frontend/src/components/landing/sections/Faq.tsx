import type { LiveResource } from "@/hooks/useLiveResource";
import type { LandingSummary } from "@/lib/landingApi";
import { Accordion, type AccordionItem } from "../primitives/Accordion";
import { ScrollReveal } from "../primitives/ScrollReveal";

export function Faq({ summary }: { summary: LiveResource<LandingSummary> }) {
  const counts = summary.data?.counts;
  const dataSources = counts?.data_sources;
  const engines = counts?.engines;
  const mcpTools = counts?.mcp_tools ?? 76;
  const marketCount =
    dataSources && engines
      ? `It includes ${dataSources} data sources and ${engines} backtest engines, plus an options portfolio engine.`
      : "It includes configured data sources and backtest engines, plus an options portfolio engine.";

  const items: AccordionItem[] = [
    {
      id: "live-trades",
      question: "Does it place live trades?",
      answer:
        "Not by default. Paper and shadow accounts never send broker orders. To place live orders, use a connector with a live-trade profile and commit a mandate. The kill switch can halt live trading.",
    },
    {
      id: "data-location",
      question: "Where does my data live?",
      answer:
        "On your machine. Kova is self-hosted. Broker credentials stay in your OS keychain, or in memory for the local bridge, and are never logged. Your model provider sees the prompts you send it.",
    },
    {
      id: "code",
      question: "Do I need to write code?",
      answer: `No. Ask in plain English in the terminal, or build a Desk workflow on the canvas. If you write code, Kova also has a CLI, an API and ${mcpTools} MCP tools.`,
    },
    {
      id: "markets",
      question: "What markets can I research?",
      answer: `Kova covers crypto, US and global equities, A-shares, Hong Kong, India, Korea, Brazil, Taiwan, Vietnam, Argentina, futures, forex, metals and options. ${marketCount}`,
    },
    {
      id: "cost",
      question: "What does it cost?",
      answer:
        "Kova is open source under the MIT licence. You pay your own model provider and any optional data subscriptions. There is no seat licence.",
    },
    {
      id: "open-source",
      question: "Is Kova open source?",
      answer:
        "Yes. Kova is a fork of Vibe-Trading by HKUDS under MIT. It keeps the upstream research engine, backtests, CLI, API and MCP server, and adds the Kova web terminal, charts, journal, edge lab and broker bridge. Third-party licenses are listed in NOTICE.",
    },
    {
      id: "quotes",
      question: "Where do quotes come from?",
      answer:
        "Quotes come from your configured data source and show the source and timestamp. If the feed is unavailable, the page shows an unavailable state.",
    },
  ];

  return (
    <section className="landing-section" id="faq" aria-labelledby="faq-title">
      <div className="landing-wrap">
        <ScrollReveal className="section-head">
          <span className="landing-kicker">Questions</span>
          <h2 id="faq-title" className="landing-h2">
            How Kova handles trading, data and cost
          </h2>
          <p className="landing-lede">
            Answers on live trading, local data, markets, licensing and pricing.
          </p>
        </ScrollReveal>
        <ScrollReveal delay={0.08}>
          <Accordion items={items} defaultOpenId="live-trades" />
        </ScrollReveal>
      </div>
    </section>
  );
}
