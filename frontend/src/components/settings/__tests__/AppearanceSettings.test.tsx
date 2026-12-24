import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18n from "@/i18n";
import { AppearanceSettings } from "../AppearanceSettings";

describe("AppearanceSettings", () => {
  beforeEach(async () => {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage("en");
  });

  it("switches the theme and persists it", () => {
    render(<AppearanceSettings />);
    const dark = screen.getByRole("radio", { name: "Dark" });
    const light = screen.getByRole("radio", { name: "Light" });
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(light).toHaveAttribute("aria-checked", "false");

    fireEvent.click(light);
    expect(light).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem("qa-theme")).toBe("light");

    fireEvent.click(dark);
    expect(dark).toHaveAttribute("aria-checked", "true");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem("qa-theme")).toBe("dark");
  });

  it("changes the interface language", async () => {
    render(<AppearanceSettings />);
    const select = screen.getByRole("combobox", { name: "Language" });
    expect(select).toHaveValue("en");

    fireEvent.change(select, { target: { value: "de" } });

    await waitFor(() => expect(i18n.language).toBe("de"));
  });
});
