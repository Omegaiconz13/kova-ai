import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { LandingMark } from "./LandingMark";

const NAV_LINKS = [
  { label: "Library", href: "#evidence" },
  { label: "Desk", href: "#desk" },
  { label: "Options", href: "#options" },
  { label: "Open source", href: "#open" },
  { label: "FAQ", href: "#faq" },
];

export function LandingNav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const firstLinkRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => firstLinkRef.current?.focus(), 60);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        menuButtonRef.current?.focus();
        return;
      }
      if (event.key !== "Tab" || !menuRef.current) return;
      const focusables = menuRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  const closeMenu = (returnFocus = false) => {
    setOpen(false);
    if (returnFocus) window.setTimeout(() => menuButtonRef.current?.focus(), 0);
  };

  return (
    <>
      <header className={`landing-nav ${scrolled ? "is-scrolled" : ""}`}>
        <div className="landing-wrap landing-nav-inner">
          <Link to="/" className="landing-brand" aria-label="Kova AI home" onClick={() => closeMenu(false)}>
            <LandingMark className="landing-brand-mark" />
            <span className="landing-brand-word">
              KOVA <b>AI</b>
            </span>
          </Link>

          <nav className="landing-nav-links" aria-label="Primary">
            {NAV_LINKS.map((link) => (
              <a key={link.href} href={link.href}>
                {link.label}
              </a>
            ))}
          </nav>

          <div className="landing-nav-actions">
            <Link to="/app" className="landing-btn landing-btn--primary landing-btn--nav">
              Launch the agent
            </Link>
            <button
              ref={menuButtonRef}
              type="button"
              className={`landing-burger ${open ? "is-open" : ""}`}
              aria-label={open ? "Close menu" : "Open menu"}
              aria-expanded={open}
              aria-controls="landing-mobile-menu"
              onClick={() => setOpen((value) => !value)}
            >
              <span aria-hidden="true" />
              <span aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {open && (
        <div id="landing-mobile-menu" className="landing-mobile-menu" ref={menuRef}>
          <nav aria-label="Mobile">
            {NAV_LINKS.map((link, index) => (
              <a
                key={link.href}
                href={link.href}
                ref={index === 0 ? firstLinkRef : undefined}
                onClick={() => closeMenu(false)}
              >
                {link.label}
              </a>
            ))}
            <Link to="/app" className="landing-btn landing-btn--primary" onClick={() => closeMenu(false)}>
              Launch the agent
            </Link>
          </nav>
        </div>
      )}
    </>
  );
}
