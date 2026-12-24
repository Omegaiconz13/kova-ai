import { useCallback, useState } from "react";
import { Check, Copy } from "lucide-react";

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection-based compatibility path.
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    textarea.remove();
  }
  return copied;
}

export function useCopy(text: string, resetMs = 1600) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    const ok = await copyText(text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), resetMs);
    }
    return ok;
  }, [text, resetMs]);
  return { copied, copy };
}

export function CopyButton({
  text,
  label,
  copiedLabel,
  className,
  resetMs = 1600,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  className?: string;
  resetMs?: number;
}) {
  const { copied, copy } = useCopy(text, resetMs);
  return (
    <button type="button" onClick={() => void copy()} className={className}>
      {copied ? (
        <Check className="h-3 w-3 text-positive" aria-hidden="true" />
      ) : (
        <Copy className="h-3 w-3" aria-hidden="true" />
      )}
      {copied ? copiedLabel : label}
    </button>
  );
}
