import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { formatNumber } from "@/lib/format";
import {
  vaultDescriptionBlocks,
  vaultLanguageLabel,
  vaultStatusKey,
  type VaultStrategyDetail as VaultStrategyDetailData,
} from "@/lib/vault";
import { MetaItem, VaultStatusBadge } from "./vaultUi";

export function VaultOverviewTab({ detail }: { detail: VaultStrategyDetailData }) {
  const { t } = useTranslation();
  const translated = detail.status === "translated";
  const descriptionBlocks = vaultDescriptionBlocks(detail.description);
  const argumentsList = Array.isArray(detail.arguments) ? detail.arguments : [];
  const backtest = detail.backtest;
  const exchanges = (backtest?.exchanges ?? [])
    .map((entry) => [entry.eid, entry.currency].filter(Boolean).join(" "))
    .filter(Boolean);

  return (
    <div className="space-y-5">
      {!translated ? (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2.5 text-xs">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-0">
            <div className="font-medium text-foreground">{t(vaultStatusKey(detail.status) as never)}</div>
            {detail.reason ? <p className="mt-0.5 text-muted-foreground">{detail.reason}</p> : null}
            {detail.reason_code ? (
              <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                {t("strategies.vault.reasonCode")}: {detail.reason_code}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <div>
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {t("strategies.vault.description")}
        </h3>
        {descriptionBlocks.length > 0 ? (
          <div className="mt-2 space-y-2 text-[13px] leading-relaxed text-muted-foreground">
            {descriptionBlocks.map((block, index) =>
              block.heading ? (
                <h4 key={index} className="pt-1 text-xs font-semibold text-foreground">
                  {block.text}
                </h4>
              ) : (
                <p key={index} className="whitespace-pre-line">
                  {block.text}
                </p>
              ),
            )}
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">{t("strategies.vault.noDescription")}</p>
        )}
        {detail.description_truncated ? (
          <p className="mt-2 text-[11px] text-muted-foreground/80">
            {t("strategies.vault.descriptionTruncated")}
          </p>
        ) : null}
      </div>

      <dl className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2 lg:grid-cols-3">
        <MetaItem label={t("strategies.vault.author")} value={detail.author || "—"} />
        <MetaItem label={t("strategies.vault.language")} value={vaultLanguageLabel(detail.language)} />
        <MetaItem
          label={t("strategies.vault.statusLabel")}
          value={<VaultStatusBadge status={detail.status} />}
        />
        <MetaItem label={t("strategies.vault.sourceLines")} value={formatNumber(detail.source_lines, { digits: 0 })} mono />
        <MetaItem
          label={t("strategies.vault.template")}
          value={detail.port?.template || "—"}
          mono
        />
        <MetaItem
          label={t("strategies.vault.engineLines")}
          value={detail.port?.engine_lines != null ? formatNumber(detail.port.engine_lines, { digits: 0 }) : "—"}
          mono
        />
        {detail.port?.engine_hash ? (
          <MetaItem
            label={t("strategies.vault.engineHash")}
            value={detail.port.engine_hash}
            mono
            className="sm:col-span-2 lg:col-span-3"
          />
        ) : null}
        {detail.indicators?.length ? (
          <MetaItem
            label={t("strategies.vault.indicators")}
            value={
              <span className="flex flex-wrap gap-1">
                {detail.indicators.map((tag) => (
                  <span
                    key={tag}
                    className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                  >
                    {tag}
                  </span>
                ))}
              </span>
            }
            className="sm:col-span-2 lg:col-span-3"
          />
        ) : null}
        {backtest && (backtest.start || backtest.end || backtest.period || exchanges.length > 0) ? (
          <MetaItem
            label={t("strategies.vault.backtestWindow")}
            value={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {backtest.start || backtest.end ? (
                  <span className="font-mono text-[11px]">
                    {backtest.start ?? "—"} → {backtest.end ?? "—"}
                  </span>
                ) : null}
                {backtest.period ? (
                  <span className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]">
                    {backtest.period}
                    {backtest.base_period ? ` / ${backtest.base_period}` : ""}
                  </span>
                ) : null}
                {exchanges.map((exchange) => (
                  <span
                    key={exchange}
                    className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]"
                  >
                    {exchange}
                  </span>
                ))}
              </span>
            }
            className="sm:col-span-2 lg:col-span-3"
          />
        ) : null}
      </dl>

      {argumentsList.length > 0 ? (
        <div className="border-t border-border pt-4">
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
            {t("strategies.vault.arguments")}
          </h3>
          <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {argumentsList.map((argument, index) => {
              const record =
                argument && typeof argument === "object"
                  ? (argument as Record<string, unknown>)
                  : null;
              const name = record?.name != null ? String(record.name) : `#${index + 1}`;
              const descriptionText =
                record?.description != null ? String(record.description) : "";
              const defaultValue = record?.default != null ? String(record.default) : "";
              return (
                <li
                  key={`${name}-${index}`}
                  className="flex items-baseline justify-between gap-2 rounded-md border border-border bg-background/60 px-2.5 py-1.5 text-[11px]"
                >
                  <span className="min-w-0">
                    <span className="font-mono text-foreground">{name}</span>
                    {descriptionText ? (
                      <span className="ms-1.5 text-muted-foreground">{descriptionText}</span>
                    ) : null}
                  </span>
                  {defaultValue ? (
                    <span className="shrink-0 font-mono text-muted-foreground">{defaultValue}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
