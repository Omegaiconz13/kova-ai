import { Link } from "react-router";
import { ScrollReveal } from "../primitives/ScrollReveal";

const DOCS_URL = "https://github.com/Omegaiconz13/kova-ai/blob/main/README.md";

export function FinalCta() {
  return (
    <section className="landing-section landing-cta" id="cta" aria-labelledby="cta-title">
      <div className="cta-aura" aria-hidden="true" />
      <div className="cta-orbit" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <div className="landing-wrap">
        <ScrollReveal className="cta-inner">
          <span className="landing-kicker">Start here</span>
          <h2 id="cta-title" className="landing-h2 cta-title">
            Start with a market question
          </h2>
          <p className="landing-lede cta-lede">
            Launch the agent, try an example prompt, or type your own question. Research and paper
            by default; live trading is opt-in, mandate-gated and kill-switch protected.
          </p>
          <div className="cta-actions">
            <Link to="/app" className="landing-btn landing-btn--primary">
              Launch the agent
            </Link>
            <a href={DOCS_URL} target="_blank" rel="noopener noreferrer" className="landing-btn landing-btn--ghost">
              Read the docs
            </a>
          </div>
          <p className="cta-note">
            <span>Open source</span>
            <span>MIT</span>
            <span>Self-hosted</span>
            <span>Nothing here is financial advice</span>
          </p>
        </ScrollReveal>
      </div>
    </section>
  );
}
