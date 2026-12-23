import { useTranslation } from "react-i18next";
import { useState, type FC } from "react";

export const QuestionCard: FC<{
  questionId: string;
  prompt: string;
  options: string[];
  allowFreeText?: boolean;
  onAnswer: (answer: string) => void;
}> = ({ prompt, options, allowFreeText = true, onAnswer }) => {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [answered, setAnswered] = useState<string | null>(null);

  const answer = (choice: string) => {
    if (answered !== null) return;
    setAnswered(choice);
    onAnswer(choice);
  };

  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50/60 p-4 space-y-3">
      <p className="font-medium">{prompt}</p>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <button
            key={option}
            type="button"
            disabled={answered !== null}
            className="rounded-md border px-3 py-1.5 hover:bg-white disabled:cursor-not-allowed disabled:opacity-60"
            onClick={() => answer(option)}
          >
            {option}
          </button>
        ))}
      </div>
      {answered !== null && (
        <p className="text-xs text-muted-foreground">{answered}</p>
      )}
      {allowFreeText && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (answered === null && value.trim()) answer(value.trim());
          }}
        >
          <input
            className="min-w-0 flex-1 rounded-md border px-2 py-1.5"
            value={value}
            disabled={answered !== null}
            onChange={(event) => setValue(event.target.value)}
            aria-label={t("agent.answerPlaceholder")}
            placeholder={t("agent.answerPlaceholder")}
          />
          <button
            className="rounded-md bg-sky-600 px-3 py-1.5 text-white disabled:opacity-60"
            type="submit"
            disabled={answered !== null}
          >
            {t("agent.send")}
          </button>
        </form>
      )}
    </div>
  );
};
