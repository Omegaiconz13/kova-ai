/**
 * LuxAlgo Library indicator pack for Kova's Vela chart.
 *
 * 38 native indicators computed in TypeScript from OHLCV bars, grouped by
 * family: Trend (8), Momentum (11), Volatility (4), Volume (4), Session (3),
 * Pattern (3), Market Structure (4), Statistics (1).
 *
 * Registered by `registerKovaExtensions()` in velaKovaExtensions.ts and listed
 * in the Markets page indicator picker through `LUX_INDICATOR_CATALOG`.
 */

import type { NativeIndicatorDescriptor } from "@luxalgo/vela/plugin";
import { LUX_MOMENTUM_INDICATORS } from "./kovaLuxMomentum";
import { LUX_PATTERN_INDICATORS } from "./kovaLuxPattern";
import { LUX_SESSION_INDICATORS } from "./kovaLuxSession";
import { LUX_STATS_INDICATORS } from "./kovaLuxStats";
import { LUX_STRUCTURE_INDICATORS } from "./kovaLuxStructure";
import { LUX_TREND_INDICATORS } from "./kovaLuxTrend";
import { LUX_VOLATILITY_INDICATORS } from "./kovaLuxVolatility";
import { LUX_VOLUME_INDICATORS } from "./kovaLuxVolume";

export interface LuxIndicatorCatalogEntry {
  id: string;
  name: string;
  type: string;
  family: string;
}

export const LUX_INDICATOR_FAMILIES = [
  "Trend",
  "Momentum",
  "Volatility",
  "Volume",
  "Session",
  "Pattern",
  "Structure",
  "Statistics",
] as const;

type LuxFamily = (typeof LUX_INDICATOR_FAMILIES)[number];

const LUX_FAMILY_INDICATORS: Record<LuxFamily, NativeIndicatorDescriptor[]> = {
  Trend: LUX_TREND_INDICATORS,
  Momentum: LUX_MOMENTUM_INDICATORS,
  Volatility: LUX_VOLATILITY_INDICATORS,
  Volume: LUX_VOLUME_INDICATORS,
  Session: LUX_SESSION_INDICATORS,
  Pattern: LUX_PATTERN_INDICATORS,
  Structure: LUX_STRUCTURE_INDICATORS,
  Statistics: LUX_STATS_INDICATORS,
};

export function luxFamily(family: string, descriptors: readonly NativeIndicatorDescriptor[]): LuxIndicatorCatalogEntry[] {
  return descriptors.map((descriptor) => ({
    id: descriptor.type.replace(/^lux\./, "lux-"),
    name: typeof descriptor.title === "string" ? descriptor.title.replace(/ \(LuxAlgo\)$/, "") : descriptor.type,
    type: descriptor.type,
    family,
  }));
}

export const LUX_INDICATORS: NativeIndicatorDescriptor[] = LUX_INDICATOR_FAMILIES.flatMap(
  (family) => LUX_FAMILY_INDICATORS[family],
);

export const LUX_INDICATOR_CATALOG: LuxIndicatorCatalogEntry[] = LUX_INDICATOR_FAMILIES.flatMap((family) =>
  luxFamily(family, LUX_FAMILY_INDICATORS[family]),
);

export {
  computeAbandonedBaby,
  computeInternalCandleStrength,
  computeRangeBreakoutSignals,
} from "./kovaLuxPattern";
export {
  computeAverageDailyRange,
  computeNrPatterns,
  computePredictiveRanges,
  computeVcp,
} from "./kovaLuxVolatility";
export {
  computeAbsorption,
  computeAnchoredVwap,
  computeElasticVwma,
  computeVolumeAdjustedMa,
} from "./kovaLuxVolume";
export {
  computeEightAmRange,
  computeOpeningRange,
  computePreviousHighsLows,
} from "./kovaLuxSession";
export {
  computeEqhEql,
  computeInstitutionalTrap,
  computeLiquiditySweeps,
  computePremiumDiscount,
} from "./kovaLuxStructure";
export { computeCorrelationTrend } from "./kovaLuxStats";
export {
  computeCenterOfGravity,
  computeInverseFisher,
  computeMacdV,
  computePrettyGood,
  computeQqeWeighted,
  computeRmi,
  computeUltimateRsi,
  computeWaveTrend,
  computeZeroLagMacd,
} from "./kovaLuxMomentum";
export {
  computeFrama,
  computeGannHiLo,
  computeHalftrend,
  computePolynomialRegressionBand,
  computeSuperSmoother,
  computeT3,
  computeTrendMagic,
} from "./kovaLuxTrend";
