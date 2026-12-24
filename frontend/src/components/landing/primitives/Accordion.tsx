import { useState, type ReactNode } from "react";
import { Minus, Plus } from "@phosphor-icons/react";

export type AccordionItem = {
  id: string;
  question: string;
  answer: ReactNode;
};

export function Accordion({
  items,
  defaultOpenId = null,
}: {
  items: AccordionItem[];
  defaultOpenId?: string | null;
}) {
  const [open, setOpen] = useState<string | null>(defaultOpenId);

  return (
    <div className="landing-accordion">
      {items.map((item) => {
        const isOpen = open === item.id;
        return (
          <div key={item.id} className={`landing-accordion-item ${isOpen ? "is-open" : ""}`}>
            <h3>
              <button
                type="button"
                className="landing-accordion-trigger"
                aria-expanded={isOpen}
                aria-controls={`acc-${item.id}`}
                id={`acc-trigger-${item.id}`}
                onClick={() => setOpen(isOpen ? null : item.id)}
              >
                <span>{item.question}</span>
                <span className="landing-accordion-icon" aria-hidden="true">
                  {isOpen ? <Minus size={16} weight="regular" /> : <Plus size={16} weight="regular" />}
                </span>
              </button>
            </h3>
            <div
              id={`acc-${item.id}`}
              role="region"
              aria-labelledby={`acc-trigger-${item.id}`}
              className="landing-accordion-panel"
              hidden={!isOpen}
            >
              <p>{item.answer}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}
