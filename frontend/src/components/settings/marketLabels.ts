import type { TFunction } from "i18next";

export function marketLabel(t: TFunction, market: string): string {
  switch (market) {
    case "a_share": return t("settings.sourcePriority.markets.a_share");
    case "us_equity": return t("settings.sourcePriority.markets.us_equity");
    case "hk_equity": return t("settings.sourcePriority.markets.hk_equity");
    case "india_equity": return t("settings.sourcePriority.markets.india_equity");
    case "jp_equity": return t("settings.sourcePriority.markets.jp_equity");
    case "kr_equity": return t("settings.sourcePriority.markets.kr_equity");
    case "ca_equity": return t("settings.sourcePriority.markets.ca_equity");
    case "taiwan_equity": return t("settings.sourcePriority.markets.taiwan_equity");
    case "vietnam_equity": return t("settings.sourcePriority.markets.vietnam_equity");
    case "europe_equity": return t("settings.sourcePriority.markets.europe_equity");
    case "ar_equity": return t("settings.sourcePriority.markets.ar_equity");
    case "br_equity": return t("settings.sourcePriority.markets.br_equity");
    case "uk_equity": return t("settings.sourcePriority.markets.uk_equity");
    case "index": return t("settings.sourcePriority.markets.index");
    case "crypto": return t("settings.sourcePriority.markets.crypto");
    case "futures": return t("settings.sourcePriority.markets.futures");
    case "fund": return t("settings.sourcePriority.markets.fund");
    case "macro": return t("settings.sourcePriority.markets.macro");
    case "forex": return t("settings.sourcePriority.markets.forex");
    default: return market;
  }
}
