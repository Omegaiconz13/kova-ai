import { useTranslation } from "react-i18next";
import { Cpu, Download, Loader2 } from "lucide-react";
import { CopyButton } from "@/components/common/CopyButton";
import { formatNumber } from "@/lib/format";
import type {
  VaultEngineResponse,
  VaultStrategyDetail as VaultStrategyDetailData,
} from "@/lib/vault";
import { EmptyNote, VaultCodeBlock, WarningsList } from "./vaultUi";

interface Props {
  detail: VaultStrategyDetailData;
  engine: VaultEngineResponse | undefined;
  busy: boolean;
  onMaterialize: () => void;
}

export function VaultEngineTab({ detail, engine, busy, onMaterialize }: Props) {
  const { t } = useTranslation();
  if (detail.status !== "translated") {
    return <EmptyNote>{t("strategies.vault.engineUnavailable")}</EmptyNote>;
  }
  if (!engine) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-center">
        <Cpu className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden="true" />
        <p className="mx-auto mt-2 max-w-sm text-xs leading-relaxed text-muted-foreground">
          {t("strategies.vault.engineEmpty")}
        </p>
        <button
          type="button"
          onClick={onMaterialize}
          disabled={busy}
          className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {busy ? t("strategies.vault.materializing") : t("strategies.vault.materialize")}
        </button>
      </div>
    );
  }
  return (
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
          <CopyButton
            text={engine.engine_source}
            label={t("strategies.vault.copy")}
            copiedLabel={t("strategies.vault.copied")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-[#38BDF8]/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          />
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
