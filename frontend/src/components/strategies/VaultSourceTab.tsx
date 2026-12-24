import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/common/CopyButton";
import type { VaultStrategyDetail as VaultStrategyDetailData } from "@/lib/vault";
import { EmptyNote, VaultCodeBlock } from "./vaultUi";

export function VaultSourceTab({ detail }: { detail: VaultStrategyDetailData }) {
  const { t } = useTranslation();
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {t("strategies.vault.lines", { count: detail.source_lines })}
        </span>
        {detail.source ? (
          <CopyButton
            text={detail.source}
            label={t("strategies.vault.copy")}
            copiedLabel={t("strategies.vault.copied")}
            className="inline-flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-[#38BDF8]/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          />
        ) : null}
      </div>
      {detail.source ? (
        <VaultCodeBlock key={`${detail.id}-source`} source={detail.source} />
      ) : (
        <EmptyNote>{t("strategies.vault.sourceEmpty")}</EmptyNote>
      )}
    </div>
  );
}
