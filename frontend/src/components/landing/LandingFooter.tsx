import { Link } from "react-router";
import { LandingMark } from "./LandingMark";

const GITHUB_URL = "https://github.com/Omegaiconz13/kova-ai";

export function LandingFooter() {
  return (
    <footer className="landing-footer">
      <div className="landing-wrap">
        <div className="footer-grid">
          <div className="footer-brand">
            <Link to="/" className="landing-brand" aria-label="Kova AI home">
              <LandingMark className="landing-brand-mark" />
              <span className="landing-brand-word">
                KOVA <b>AI</b>
              </span>
            </Link>
            <p>
              Ask in plain English. Get a backtest, a chart review or a journal diagnosis with the
              source, bars, fills and fees attached.
            </p>
            <div className="footer-badges">
              <span>MIT</span>
              <span>Self-hosted</span>
              <span>Paper and shadow first</span>
            </div>
          </div>

          <div className="footer-cols">
            <div>
              <h3>Product</h3>
              <Link to="/app">Agent</Link>
              <Link to="/desk">Desk</Link>
              <Link to="/charts">Charts</Link>
              <Link to="/journal">Journal</Link>
              <Link to="/quant-lab">Quant Lab</Link>
              <Link to="/about">About</Link>
            </div>
            <div>
              <h3>Open source</h3>
              <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
                GitHub
              </a>
              <a href={`${GITHUB_URL}#-quick-start`} target="_blank" rel="noopener noreferrer">
                Setup guide
              </a>
              <a href="https://github.com/Omegaiconz13/kova-ai/blob/main/guides/mcp.md" target="_blank" rel="noopener noreferrer">
                MCP
              </a>
              <a href="https://github.com/Omegaiconz13/kova-ai/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">
                MIT licence
              </a>
            </div>
            <div>
              <h3>Trust</h3>
              <a href="#faq">Research and paper by default</a>
              <a href="#clean">Paper &amp; shadow</a>
              <a href="https://github.com/Omegaiconz13/kova-ai/blob/main/tools/broker-bridge/README.md" target="_blank" rel="noopener noreferrer">
                Read-only bridge
              </a>
              <a href="#faq">Not financial advice</a>
            </div>
          </div>
        </div>

        <div className="footer-bottom">
          <p className="footer-meta">
            <span>© 2026 Kova AI</span>
            <span>MIT</span>
            <span>Third-party licenses in NOTICE</span>
            <span>A fork of Vibe-Trading by HKUDS</span>
            <span>Charts powered by Vela</span>
          </p>
          <p className="footer-legal">
            Research and paper by default. Live trading is opt-in, mandate-gated and kill-switch
            protected. Nothing here is financial advice.
          </p>
        </div>
      </div>
    </footer>
  );
}
