import { useTranslation } from "react-i18next";
import { CheckCircle2, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import type {
  VaultInput,
  VaultStrategyDetail as VaultStrategyDetailData,
  VaultValidationResponse,
} from "@/lib/vault";
import { JsonBlock, MetaItem, ValidationCheck, VaultStatusBadge, WarningsList } from "./vaultUi";

interface Props {
  detail: VaultStrategyDetailData;
  validation: VaultValidationResponse | undefined;
  busy: boolean;
  onValidate: () => void;
}

export function VaultValidationTab({ detail, validation, busy, onValidate }: Props) {
  const { t } = useTranslation();
  const translated = detail.status === "translated";
  return (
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
            onClick={onValidate}
            disabled={!translated || busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs transition-colors hover:border-[#38BDF8]/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {busy ? t("strategies.vault.validating") : t("strategies.vault.validate")}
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
