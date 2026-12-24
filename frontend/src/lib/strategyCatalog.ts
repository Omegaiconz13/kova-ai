import { STRATEGY_PRESETS, type StrategyPreset } from "@/lib/options";

export type StrategyPlatformId =
  | "mt5"
  | "mt4"
  | "vela"
  | "pinets"
  | "python"
  | "ninjatrader";

export type StrategyStatus = "available" | "coming_soon";

export interface StrategyPlatformDefinition {
  id: StrategyPlatformId;
  labelKey: string;
  descriptionKey: string;
  status: StrategyStatus;
}

/**
 * Platforms that strategies can be filed under. NinjaTrader is shown as coming
 * soon; the other platforms are ready to receive strategies in later drops.
 */
export const STRATEGY_PLATFORMS: readonly StrategyPlatformDefinition[] = [
  {
    id: "mt5",
    labelKey: "strategies.platforms.mt5",
    descriptionKey: "strategies.platformDescriptions.mt5",
    status: "available",
  },
  {
    id: "mt4",
    labelKey: "strategies.platforms.mt4",
    descriptionKey: "strategies.platformDescriptions.mt4",
    status: "available",
  },
  {
    id: "vela",
    labelKey: "strategies.platforms.vela",
    descriptionKey: "strategies.platformDescriptions.vela",
    status: "available",
  },
  {
    id: "pinets",
    labelKey: "strategies.platforms.pinets",
    descriptionKey: "strategies.platformDescriptions.pinets",
    status: "available",
  },
  {
    id: "python",
    labelKey: "strategies.platforms.python",
    descriptionKey: "strategies.platformDescriptions.python",
    status: "available",
  },
  {
    id: "ninjatrader",
    labelKey: "strategies.platforms.ninjatrader",
    descriptionKey: "strategies.platformDescriptions.ninjatrader",
    status: "coming_soon",
  },
] as const;

export type StrategyMarketId = "options";

export type StrategyOutlookGroup = "bullish" | "bearish" | "neutral" | "volatility" | "range";

export interface StrategyOutlookGroupDefinition {
  id: StrategyOutlookGroup;
  labelKey: string;
}

export const STRATEGY_OUTLOOK_GROUPS: readonly StrategyOutlookGroupDefinition[] = [
  { id: "bullish", labelKey: "strategies.outlookGroups.bullish" },
  { id: "bearish", labelKey: "strategies.outlookGroups.bearish" },
  { id: "neutral", labelKey: "strategies.outlookGroups.neutral" },
  { id: "volatility", labelKey: "strategies.outlookGroups.volatility" },
  { id: "range", labelKey: "strategies.outlookGroups.range" },
] as const;

export interface StrategyCatalogItem {
  id: string;
  presetId: string;
  nameKey: string;
  market: StrategyMarketId;
  platforms: readonly StrategyPlatformId[];
  outlookKey: string;
  outlookGroup: StrategyOutlookGroup;
  riskKey: string;
  descriptionKey: string;
}

interface PresetMetadata {
  outlook: string;
  outlookGroup: StrategyOutlookGroup;
  risk: "defined" | "undefined";
  description: string;
}

const PRESET_METADATA: Record<string, PresetMetadata> = {
  long_call: {
    outlook: "Bullish",
    outlookGroup: "bullish",
    risk: "defined",
    description:
      "Buy one call. Profit when the underlying rises above the strike plus the premium paid, and loss is limited to that premium.",
  },
  long_put: {
    outlook: "Bearish",
    outlookGroup: "bearish",
    risk: "defined",
    description:
      "Buy one put. Profit when the underlying falls below the strike minus the premium paid, and loss is limited to that premium.",
  },
  bull_call_spread: {
    outlook: "Bullish",
    outlookGroup: "bullish",
    risk: "defined",
    description:
      "Buy a lower-strike call and sell a higher-strike call. Profit is capped at the strike difference minus the net debit.",
  },
  bear_put_spread: {
    outlook: "Bearish",
    outlookGroup: "bearish",
    risk: "defined",
    description:
      "Buy a higher-strike put and sell a lower-strike put. Profit is capped at the strike difference minus the net debit.",
  },
  bull_put_spread: {
    outlook: "Neutral to bullish",
    outlookGroup: "neutral",
    risk: "defined",
    description:
      "Sell a higher-strike put and buy a lower-strike put. Keep the credit if the underlying stays above the short put.",
  },
  bear_call_spread: {
    outlook: "Neutral to bearish",
    outlookGroup: "neutral",
    risk: "defined",
    description:
      "Sell a lower-strike call and buy a higher-strike call. Keep the credit if the underlying stays below the short call.",
  },
  long_straddle: {
    outlook: "Big move either way",
    outlookGroup: "volatility",
    risk: "defined",
    description:
      "Buy a call and a put at the same strike. Profit when the underlying moves far enough in either direction to cover the debit.",
  },
  long_strangle: {
    outlook: "Big move either way",
    outlookGroup: "volatility",
    risk: "defined",
    description:
      "Buy an out-of-the-money put and call. Profit when the underlying moves sharply in either direction.",
  },
  iron_condor: {
    outlook: "Range-bound",
    outlookGroup: "range",
    risk: "defined",
    description:
      "Sell a put spread and a call spread around the current price. Profit when the underlying stays between the short strikes.",
  },
  iron_butterfly: {
    outlook: "Low volatility",
    outlookGroup: "range",
    risk: "defined",
    description:
      "Sell an at-the-money call and put, and buy protective wings. Profit when the underlying stays near the short strikes.",
  },
  call_butterfly: {
    outlook: "Pinned to the middle strike",
    outlookGroup: "range",
    risk: "defined",
    description:
      "Buy a lower-strike call, sell two middle calls and buy a higher-strike call. Profit when the underlying finishes near the middle strike.",
  },
  ratio_call_spread: {
    outlook: "Moderately bullish",
    outlookGroup: "bullish",
    risk: "undefined",
    description:
      "Buy one at-the-money call and sell two higher-strike calls. The extra short call leaves unlimited risk above the upper strike.",
  },
};

function metadataFor(preset: StrategyPreset): PresetMetadata {
  return (
    PRESET_METADATA[preset.id] ?? {
      outlook: "Options",
      outlookGroup: "neutral",
      risk: "defined",
      description: "Prebuilt options structure.",
    }
  );
}

/** The twelve built-in option structures, ready for more platform entries later. */
export const STRATEGY_CATALOG: readonly StrategyCatalogItem[] = STRATEGY_PRESETS.map(
  (preset) => {
    const meta = metadataFor(preset);
    return {
      id: preset.id,
      presetId: preset.id,
      nameKey: preset.nameKey,
      market: "options",
      platforms: ["python"],
      outlookKey: `strategies.items.${preset.id}.outlook`,
      outlookGroup: meta.outlookGroup,
      riskKey: meta.risk === "undefined" ? "strategies.riskUndefined" : "strategies.riskDefined",
      descriptionKey: `strategies.items.${preset.id}.description`,
    };
  },
);

export function getStrategyCatalogItem(id: string | undefined): StrategyCatalogItem | undefined {
  return STRATEGY_CATALOG.find((item) => item.id === id);
}

export function getStrategyPlatform(id: StrategyPlatformId): StrategyPlatformDefinition | undefined {
  return STRATEGY_PLATFORMS.find((platform) => platform.id === id);
}

export function strategyCountByPlatform(id: StrategyPlatformId): number {
  return STRATEGY_CATALOG.filter((item) => item.platforms.includes(id)).length;
}

export function strategyCountByOutlook(id: StrategyOutlookGroup): number {
  return STRATEGY_CATALOG.filter((item) => item.outlookGroup === id).length;
}

export function firstPlatformLabel(platforms: readonly StrategyPlatformId[]): StrategyPlatformId | null {
  return platforms[0] ?? null;
}

export const STRATEGY_PRESET_METADATA = PRESET_METADATA;
