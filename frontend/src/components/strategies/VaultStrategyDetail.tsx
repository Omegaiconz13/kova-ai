import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft,
  Cpu,
  ExternalLink,
  FileCode2,
  FileText,
  Loader2,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { api } from "@/lib/api";
import {
  vaultLanguageLabel,
  type VaultEngineResponse,
  type VaultStrategyDetail as VaultStrategyDetailData,
  type VaultStrategySummary,
  type VaultValidationResponse,
} from "@/lib/vault";
import { VaultLanguageBadge, VaultStatusBadge } from "./vaultUi";
import { VaultOverviewTab } from "./VaultOverviewTab";
import { VaultSourceTab } from "./VaultSourceTab";
import { VaultEngineTab } from "./VaultEngineTab";
import { VaultValidationTab } from "./VaultValidationTab";
import { useVaultResource } from "./useVaultResource";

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
  const [tab, setTab] = useState<DetailTab>("overview");
  const detailResource = useVaultResource<VaultStrategyDetailData>(
    strategyId,
    (id, signal) => api.getVaultStrategy(id, true, signal),
    { auto: true, errorMessage: t("strategies.vault.loadError") },
  );
  const engineResource = useVaultResource<VaultEngineResponse>(
    strategyId,
    (id) => api.materializeVaultStrategy(id),
    { errorMessage: t("strategies.vault.materializeError") },
  );
  const validationResource = useVaultResource<VaultValidationResponse>(
    strategyId,
    (id) => api.validateVaultStrategy(id),
    { errorMessage: t("strategies.vault.validationError") },
  );
  const detail = detailResource.data;
  const engine = engineResource.data;
  const validation = validationResource.data;

  useEffect(() => {
    setTab("overview");
  }, [strategyId]);

  async function materialize() {
    if (!detail) return;
    const response = await engineResource.run();
    if (response) setTab("engine");
  }

  async function validate() {
    if (!detail) return;
    const response = await validationResource.run();
    if (response) setTab("validation");
  }

  if (detailResource.error && !detail) {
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
          {detailResource.error}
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
            disabled={!translated || engineResource.busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {engineResource.busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {engineResource.busy ? t("strategies.vault.materializing") : t("strategies.vault.materialize")}
          </button>
          <button
            type="button"
            onClick={() => void validate()}
            disabled={!translated || validationResource.busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {validationResource.busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {validationResource.busy ? t("strategies.vault.validating") : t("strategies.vault.validate")}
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
        {engineResource.error ? (
          <p role="alert" className="mt-2 text-xs text-danger">
            {engineResource.error}
          </p>
        ) : null}
        {validationResource.error ? (
          <p role="alert" className="mt-2 text-xs text-danger">
            {validationResource.error}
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
        {tab === "overview" ? <VaultOverviewTab detail={detail} /> : null}
        {tab === "source" ? <VaultSourceTab detail={detail} /> : null}
        {tab === "engine" ? (
          <VaultEngineTab
            detail={detail}
            engine={engine}
            busy={engineResource.busy}
            onMaterialize={() => void materialize()}
          />
        ) : null}
        {tab === "validation" ? (
          <VaultValidationTab
            detail={detail}
            validation={validation}
            busy={validationResource.busy}
            onValidate={() => void validate()}
          />
        ) : null}
      </div>
    </article>
  );
}
