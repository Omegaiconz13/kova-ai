import { useTranslation } from "react-i18next";
import { useState, type FC } from "react";

export const QuestionCard: FC<{
  questionId: string;
  prompt: string;
  options: string[];
  allowFreeText?: boolean;
  onAnswer: (answer: string) => void | boolean | Promise<boolean | void>;
}> = ({ prompt, options, allowFreeText = true, onAnswer }) => {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);
  const busy = pending !== null || answered !== null;

  const answer = (choice: string) => {
    if (busy) return;
    const result = onAnswer(choice);
    if (typeof result === "object" && result !== null) {
      setPending(choice);
      Promise.resolve(result).then(
        (accepted) => {
          setPending(null);
          if (accepted !== false) setAnswered(choice);
        },
        () => setPending(null),
      );
      return;
    }
    if (result === false) return;
    setAnswered(choice);
  };

  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-4 space-y-3">
      <p className="font-medium">{prompt}</p>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <button
            key={option}
            type="button"
            disabled={busy}
            className="rounded-md border px-3 py-1.5 hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => answer(option)}
          >
            {option}
          </button>
        ))}
      </div>
      {(answered ?? pending) !== null && (
        <p className="text-xs text-muted-foreground">{answered ?? pending}</p>
      )}
      {allowFreeText && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && value.trim()) answer(value.trim());
          }}
        >
          <input
            className="min-w-0 flex-1 rounded-md border px-2 py-1.5"
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
            aria-label={t("agent.answerPlaceholder")}
            placeholder={t("agent.answerPlaceholder")}
          />
          <button
            className="rounded-md bg-sky-600 px-3 py-1.5 text-white disabled:opacity-60"
            type="submit"
            disabled={busy}
          >
            {t("agent.send")}
          </button>
        </form>
      )}
    </div>
  );
};
