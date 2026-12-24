import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Loader2,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import { formatNumber } from "@/lib/format";
import {
  vaultDescriptionBlocks,
  vaultLanguageLabel,
  vaultStatusKey,
  type VaultEngineResponse,
  type VaultInput,
  type VaultStrategyDetail as VaultStrategyDetailData,
  type VaultStrategySummary,
  type VaultValidationResponse,
} from "@/lib/vault";
import { VaultCodeBlock, VaultLanguageBadge, VaultStatusBadge } from "./vaultUi";

type DetailTab = "overview" | "source" | "engine" | "validation";

const TABS: ReadonlyArray<{ id: DetailTab; labelKey: string; icon: typeof FileText }> = [
  { id: "overview", labelKey: "strategies.vault.tabOverview", icon: FileText },
  { id: "source", labelKey: "strategies.vault.tabSource", icon: FileCode2 },
  { id: "engine", labelKey: "strategies.vault.tabEngine", icon: Cpu },
  { id: "validation", labelKey: "strategies.vault.tabValidation", icon: ShieldCheck },
];

interface Props {
  strategyId: string;
  onBack: () => void;
  onAskAi: (strategy: VaultStrategySummary | VaultStrategyDetailData) => void;
}

export function VaultStrategyDetail({ strategyId, onBack, onAskAi }: Props) {
  const { t } = useTranslation();
  const [details, setDetails] = useState<Record<string, VaultStrategyDetailData>>({});
  const [detailError, setDetailError] = useState<string | null>(null);
  const [engines, setEngines] = useState<Record<string, VaultEngineResponse>>({});
  const [engineBusy, setEngineBusy] = useState(false);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [validations, setValidations] = useState<Record<string, VaultValidationResponse>>({});
  const [validationBusy, setValidationBusy] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [tab, setTab] = useState<DetailTab>("overview");

  const detail = details[strategyId];
  const engine = engines[strategyId];
  const validation = validations[strategyId];

  useEffect(() => {
    setTab("overview");
    setEngineError(null);
    setValidationError(null);
  }, [strategyId]);

  useEffect(() => {
    if (details[strategyId]) {
      setDetailError(null);
      return;
    }
    let active = true;
    const controller = new AbortController();
    setDetailError(null);
    api
      .getVaultStrategy(strategyId, true, controller.signal)
      .then((response) => {
        if (!active) return;
        setDetails((current) => ({ ...current, [strategyId]: response }));
      })
      .catch((cause) => {
        if (!active || controller.signal.aborted) return;
        setDetailError(cause instanceof Error ? cause.message : t("strategies.vault.loadError"));
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [details, strategyId, t]);

  async function materialize() {
    if (!detail || engineBusy) return;
    setEngineBusy(true);
    setEngineError(null);
    try {
      const response = await api.materializeVaultStrategy(strategyId);
      setEngines((current) => ({ ...current, [strategyId]: response }));
      setTab("engine");
    } catch (cause) {
      setEngineError(cause instanceof Error ? cause.message : t("strategies.vault.materializeError"));
    } finally {
      setEngineBusy(false);
    }
  }

  async function validate() {
    if (!detail || validationBusy) return;
    setValidationBusy(true);
    setValidationError(null);
    try {
      const response = await api.validateVaultStrategy(strategyId);
      setValidations((current) => ({ ...current, [strategyId]: response }));
      setTab("validation");
    } catch (cause) {
      setValidationError(cause instanceof Error ? cause.message : t("strategies.vault.validationError"));
    } finally {
      setValidationBusy(false);
    }
  }

  if (detailError && !detail) {
    return (
      <div className="rounded-2xl border border-danger/30 bg-card p-5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {t("strategies.vault.backToResults")}
        </button>
        <p role="alert" className="mt-3 text-sm text-danger">
          {detailError}
        </p>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="rounded-2xl border border-border bg-card p-5">
        <div className="animate-pulse space-y-3">
          <div className="h-4 w-24 rounded bg-muted" />
          <div className="h-6 w-2/3 rounded bg-muted" />
          <div className="h-3 w-1/2 rounded bg-muted" />
          <div className="h-9 w-64 rounded-lg bg-muted" />
          <div className="h-48 rounded-lg bg-muted/60" />
        </div>
      </div>
    );
  }

  const translated = detail.status === "translated";
  const descriptionBlocks = vaultDescriptionBlocks(detail.description);
  const argumentsList = Array.isArray(detail.arguments) ? detail.arguments : [];
  const backtest = detail.backtest;
  const exchanges = (backtest?.exchanges ?? [])
    .map((entry) => [entry.eid, entry.currency].filter(Boolean).join(" "))
    .filter(Boolean);

  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card">
      <header className="border-b border-border p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onBack}
            className="me-1 inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:hidden"
          >
            <ArrowLeft className="h-3 w-3" aria-hidden="true" />
            {t("strategies.vault.backToResults")}
          </button>
          <VaultStatusBadge status={detail.status} />
          <VaultLanguageBadge language={detail.language} />
          {detail.port?.template ? (
            <span className="rounded-full border border-border px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
              {detail.port.template}
            </span>
          ) : null}
          {detail.detail_url ? (
            <a
              href={detail.detail_url}
              target="_blank"
              rel="noreferrer noopener"
              className="ms-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
            >
              {t("strategies.vault.upstream")}
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          ) : null}
        </div>

        <h2 className="mt-3 text-lg font-semibold tracking-tight sm:text-xl">{detail.name}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {detail.author ? (
            <>
              <span>{detail.author}</span>
              <span aria-hidden="true"> · </span>
            </>
          ) : null}
          <span>{vaultLanguageLabel(detail.language)}</span>
          <span aria-hidden="true"> · </span>
          <span>{t("strategies.vault.lines", { count: detail.source_lines })}</span>
          {detail.last_modified ? (
            <>
              <span aria-hidden="true"> · </span>
              <span>{detail.last_modified}</span>
            </>
          ) : null}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void materialize()}
            disabled={!translated || engineBusy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {engineBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {engineBusy ? t("strategies.vault.materializing") : t("strategies.vault.materialize")}
          </button>
          <button
            type="button"
            onClick={() => void validate()}
            disabled={!translated || validationBusy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {validationBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {validationBusy ? t("strategies.vault.validating") : t("strategies.vault.validate")}
          </button>
          <button
            type="button"
            onClick={() => onAskAi(detail)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#38BDF8]/40 bg-[#38BDF8]/10 px-3 py-1.5 text-xs font-medium text-[#38BDF8] transition-colors hover:border-[#38BDF8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            {t("strategies.vault.backtestWithAi")}
          </button>
        </div>
        {!translated ? (
          <p className="mt-2 text-[11px] text-muted-foreground">
            {t("strategies.vault.materializeUnavailable")}
          </p>
        ) : null}
        {engineError ? (
          <p role="alert" className="mt-2 text-xs text-danger">
            {engineError}
          </p>
        ) : null}
        {validationError ? (
          <p role="alert" className="mt-2 text-xs text-danger">
            {validationError}
          </p>
        ) : null}
      </header>

      <div
        role="tablist"
        aria-label={detail.name}
        className="flex flex-wrap items-center gap-1 border-b border-border px-3 pt-2"
      >
        {TABS.map((entry) => {
          const Icon = entry.icon;
          const selected = tab === entry.id;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => setTab(entry.id)}
              className={cn(
                "relative -mb-px inline-flex h-9 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                selected
                  ? "border-[#38BDF8] font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              {t(entry.labelKey as never)}
            </button>
          );
        })}
      </div>

      <div role="tabpanel" className="min-h-[320px] p-4 sm:p-5">
        {tab === "overview" ? (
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
        ) : null}

        {tab === "source" ? (
          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">
                {t("strategies.vault.lines", { count: detail.source_lines })}
              </span>
              {detail.source ? <CopyButton text={detail.source} /> : null}
            </div>
            {detail.source ? (
              <VaultCodeBlock key={`${detail.id}-source`} source={detail.source} />
            ) : (
              <EmptyNote>{t("strategies.vault.sourceEmpty")}</EmptyNote>
            )}
          </div>
        ) : null}

        {tab === "engine" ? (
          !translated ? (
            <EmptyNote>{t("strategies.vault.engineUnavailable")}</EmptyNote>
          ) : engine ? (
            <div>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span>
                    {t("strategies.vault.engineLines")}:{" "}
                    <span className="font-mono text-foreground">{formatNumber(engine.engine_lines, { digits: 0 })}</span>
                  </span>
                  <span>
                    {t("strategies.vault.engineHash")}:{" "}
                    <span className="font-mono text-foreground" title={engine.engine_hash}>
                      {engine.engine_hash.slice(0, 12)}…
                    </span>
                  </span>
                  {engine.template ? (
                    <span>
                      {t("strategies.vault.template")}:{" "}
                      <span className="font-mono text-foreground">{engine.template}</span>
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <CopyButton text={engine.engine_source} />
                  <button
                    type="button"
                    onClick={() => downloadEngine(engine)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-[#38BDF8]/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    {t("strategies.vault.download")}
                  </button>
                </div>
              </div>
              <VaultCodeBlock key={`${detail.id}-engine`} source={engine.engine_source} />
              {engine.warnings?.length ? <WarningsList warnings={engine.warnings} /> : null}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-border p-6 text-center">
              <Cpu className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden="true" />
              <p className="mx-auto mt-2 max-w-sm text-xs leading-relaxed text-muted-foreground">
                {t("strategies.vault.engineEmpty")}
              </p>
              <button
                type="button"
                onClick={() => void materialize()}
                disabled={engineBusy}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
              >
                {engineBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {engineBusy ? t("strategies.vault.materializing") : t("strategies.vault.materialize")}
              </button>
            </div>
          )
        ) : null}

        {tab === "validation" ? (
          <div className="space-y-5">
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <MetaItem
                label={t("strategies.vault.statusLabel")}
                value={<VaultStatusBadge status={detail.status} />}
              />
              <MetaItem label={t("strategies.vault.template")} value={detail.port?.template || "—"} mono />
              <MetaItem
                label={t("strategies.vault.engineHash")}
                value={detail.port?.engine_hash || "—"}
                mono
                className="break-all"
              />
              {detail.reason_code ? (
                <MetaItem label={t("strategies.vault.reasonCode")} value={detail.reason_code} mono />
              ) : null}
              {detail.reason ? (
                <MetaItem label={t("strategies.vault.reason")} value={detail.reason} className="sm:col-span-2" />
              ) : null}
            </dl>

            {detail.port?.params && Object.keys(detail.port.params).length > 0 ? (
              <JsonBlock label={t("strategies.vault.params")} value={detail.port.params} />
            ) : null}

            {detail.port?.inputs?.length ? (
              <div>
                <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t("strategies.vault.inputs")}
                </h3>
                <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
                  {detail.port.inputs.map((input, index) => (
                    <InputRow key={input.name ?? input.param ?? index} input={input} />
                  ))}
                </ul>
              </div>
            ) : null}

            {detail.port?.decl && Object.keys(detail.port.decl).length > 0 ? (
              <JsonBlock label={t("strategies.vault.decl")} value={detail.port.decl} />
            ) : null}

            {detail.port?.warnings?.length ? <WarningsList warnings={detail.port.warnings} /> : null}

            <div className="border-t border-border pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  {t("strategies.vault.validationTitle")}
                </h3>
                <button
                  type="button"
                  onClick={() => void validate()}
                  disabled={!translated || validationBusy}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
                >
                  {validationBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {validationBusy ? t("strategies.vault.validating") : t("strategies.vault.validate")}
                </button>
              </div>

              {validation ? (
                <div className="mt-3 space-y-3">
                  <div
                    role="status"
                    className={cn(
                      "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium",
                      validation.ok
                        ? "border-positive/30 bg-positive/5 text-positive"
                        : "border-danger/30 bg-danger/5 text-danger",
                    )}
                  >
                    {validation.ok ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    {validation.ok ? t("strategies.vault.validationOk") : t("strategies.vault.validationFailed")}
                  </div>
                  {validation.syntax_ok !== undefined ? (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <ValidationCheck label={t("strategies.vault.checkSyntax")} ok={Boolean(validation.syntax_ok)} />
                      <ValidationCheck
                        label={t("strategies.vault.checkAstGuard")}
                        ok={Boolean(validation.ast_guard_ok)}
                      />
                      <ValidationCheck label={t("strategies.vault.checkLoad")} ok={Boolean(validation.load_ok)} />
                      <ValidationCheck
                        label={t("strategies.vault.checkContract")}
                        ok={Boolean(validation.contract_ok)}
                      />
                    </div>
                  ) : null}
                  {validation.signal_changes !== undefined || validation.nonzero_bars !== undefined ? (
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-muted-foreground">
                      <span>
                        {t("strategies.vault.signalChanges")}:{" "}
                        <span className="font-mono text-foreground">
                          {formatNumber(validation.signal_changes ?? 0, { digits: 0 })}
                        </span>
                      </span>
                      <span>
                        {t("strategies.vault.nonzeroBars")}:{" "}
                        <span className="font-mono text-foreground">
                          {formatNumber(validation.nonzero_bars ?? 0, { digits: 0 })}
                        </span>
                      </span>
                    </div>
                  ) : null}
                  {validation.error ? (
                    <p role="alert" className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 font-mono text-[11px] text-danger">
                      {validation.error}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">{t("strategies.vault.validationNotRun")}</p>
              )}
              <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
                {t("strategies.vault.syntheticNote")}
              </p>
            </div>
          </div>
        ) : null}
      </div>
    </article>
  );
}

function MetaItem({
  label,
  value,
  mono,
  className,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn("mt-1 break-words text-xs text-foreground", mono && "font-mono text-[11px]")}>
        {value}
      </dd>
    </div>
  );
}

function EmptyNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
      {children}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable in this context */
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-[#38BDF8]/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      {copied ? (
        <Check className="h-3 w-3 text-positive" aria-hidden="true" />
      ) : (
        <Copy className="h-3 w-3" aria-hidden="true" />
      )}
      {copied ? t("strategies.vault.copied") : t("strategies.vault.copy")}
    </button>
  );
}

function InputRow({ input }: { input: VaultInput }) {
  return (
    <li className="flex items-baseline justify-between gap-2 rounded-md border border-border bg-background/60 px-2.5 py-1.5 text-[11px]">
      <span className="min-w-0">
        <span className="font-mono text-foreground">{input.name ?? input.param ?? "—"}</span>
        {input.title ? <span className="ms-1.5 text-muted-foreground">{input.title}</span> : null}
      </span>
      <span className="shrink-0 font-mono text-muted-foreground">
        {String(input.default ?? "—")}
        {input.kind ? ` · ${input.kind}` : ""}
      </span>
    </li>
  );
}

function JsonBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</h3>
      <pre
        dir="ltr"
        className="mt-2 overflow-x-auto rounded-lg border border-border bg-[#070708] p-3 font-mono text-[11px] leading-5 text-foreground/90"
      >
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

function WarningsList({ warnings }: { warnings: string[] }) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2.5">
      <h3 className="text-[11px] font-medium uppercase tracking-wide text-warning">
        {t("strategies.vault.warnings")}
      </h3>
      <ul className="mt-1.5 list-disc space-y-1 ps-4 text-[11px] text-muted-foreground">
        {warnings.map((warning, index) => (
          <li key={index}>{warning}</li>
        ))}
      </ul>
    </div>
  );
}

function ValidationCheck({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg border px-3 py-2 text-xs",
        ok ? "border-positive/25 bg-positive/5 text-foreground" : "border-danger/30 bg-danger/5 text-foreground",
      )}
    >
      {ok ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-positive" aria-hidden="true" />
      ) : (
        <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
      )}
      <span className="truncate">{label}</span>
    </div>
  );
}

function downloadEngine(engine: VaultEngineResponse) {
  const blob = new Blob([engine.engine_source], { type: "text/x-python;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${engine.slug || engine.id}_signal_engine.py`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
