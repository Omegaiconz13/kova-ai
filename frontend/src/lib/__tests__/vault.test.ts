import { describe, expect, it } from "vitest";
import {
  formatVaultCount,
  stripVaultMarkdown,
  vaultDescriptionBlocks,
  vaultDescriptionPreview,
  vaultLanguageLabel,
  vaultReasonLabel,
  vaultStatusKey,
  vaultStatusTone,
} from "../vault";

describe("vault display helpers", () => {
  it("strips markdown decoration from descriptions", () => {
    const raw = [
      "![IMG](https://www.fmz.com/upload/asset/bb67127299a731da2c.png)",
      "",
      "## Overview",
      "",
      "This **EMA cross** strategy uses [`close`](https://example.com) and `ta.ema`.",
      "",
      "> Note: built for [FMZ](https://www.fmz.com/strategy/1).",
    ].join("\n");
    const clean = stripVaultMarkdown(raw);
    expect(clean).not.toContain("![IMG]");
    expect(clean).not.toContain("## Overview");
    expect(clean).toContain("Overview");
    expect(clean).toContain("This EMA cross strategy uses close and ta.ema.");
    expect(clean).toContain("Note: built for FMZ.");
  });

  it("returns the first meaningful paragraph as a list preview", () => {
    expect(vaultDescriptionPreview("![x](y)\n\nFirst paragraph.\n\nSecond paragraph.")).toBe(
      "First paragraph.",
    );
    expect(
      vaultDescriptionPreview("## Overview\n\n![IMG](https://example.com/a.png)\n\nBuys dips with an EMA filter."),
    ).toBe("Buys dips with an EMA filter.");
    expect(vaultDescriptionPreview("")).toBe("");
  });

  it("splits descriptions into heading and paragraph blocks", () => {
    const blocks = vaultDescriptionBlocks(
      "## Overview\n\nFirst paragraph.\n\n### Strategy Logic\n\nSecond paragraph.",
    );
    expect(blocks).toEqual([
      { heading: true, text: "Overview" },
      { heading: false, text: "First paragraph." },
      { heading: true, text: "Strategy Logic" },
      { heading: false, text: "Second paragraph." },
    ]);
  });

  it("maps vault statuses to labels and tones", () => {
    expect(vaultStatusKey("translated")).toBe("strategies.vault.status.translated");
    expect(vaultStatusKey("unsupported")).toBe("strategies.vault.status.unsupported");
    expect(vaultStatusKey("not_portable")).toBe("strategies.vault.status.not_portable");
    expect(vaultStatusKey("something_else")).toBe("strategies.vault.status.unknown");
    expect(vaultStatusTone("translated")).toBe("positive");
    expect(vaultStatusTone("unsupported")).toBe("warning");
    expect(vaultStatusTone("not_portable")).toBe("muted");
  });

  it("humanizes language and reason codes", () => {
    expect(vaultLanguageLabel("PineScript")).toBe("Pine Script");
    expect(vaultLanguageLabel("javascript")).toBe("JavaScript");
    expect(vaultLanguageLabel("python")).toBe("Python");
    expect(vaultReasonLabel("multi_timeframe_security")).toBe("Multi-timeframe request.security");
    expect(vaultReasonLabel("custom_reason")).toBe("Custom reason");
  });

  it("formats counts with grouping", () => {
    expect(formatVaultCount(4514)).toBe("4,514");
    expect(formatVaultCount(null)).toBe("—");
  });
});
