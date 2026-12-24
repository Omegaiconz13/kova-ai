import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "@/i18n";
import { SidebarNavigation } from "../SidebarNavigation";
import { PageHelp } from "../PageHelp";

beforeAll(async () => { await i18n.changeLanguage("en"); });

function renderNavigation(path = "/app", collapsed = false) {
  return render(<MemoryRouter initialEntries={[path]}><SidebarNavigation collapsed={collapsed} /><PageHelp /></MemoryRouter>);
}

it("keeps every feature directly reachable and distinguishes tasks from tools and setup", () => {
  renderNavigation();
  expect(within(screen.getByRole("region", { name: "Trade" })).getAllByRole("link").map((link) => link.getAttribute("href")))
    .toEqual(["/app", "/charts", "/journal", "/strategies", "/accounts"]);
  expect(within(screen.getByRole("region", { name: "Research" })).getAllByRole("link").map((link) => link.getAttribute("href")))
    .toEqual(["/desk", "/quant-lab", "/options"]);
  expect(within(screen.getByRole("region", { name: "System" })).getAllByRole("link").map((link) => link.getAttribute("href")))
    .toEqual(["/scheduled", "/settings"]);
  expect(screen.getByRole("link", { name: "Chat" })).toHaveAttribute("aria-current", "page");
});

it("retains labels and help in a compact sidebar, including nested factor routes", () => {
  renderNavigation("/alpha-zoo/compare", true);
  const link = screen.getByRole("link", { name: "Quant Lab" });
  expect(link).toHaveAttribute("aria-current", "page");
  expect(link).toHaveAttribute("title", expect.stringContaining("factors and correlations"));
  expect(screen.getByRole("navigation").querySelectorAll('[aria-current="page"]')).toHaveLength(1);
});

it("explains the research playbook and links to the research assistant", () => {
  renderNavigation("/reports");
  fireEvent.click(screen.getByText("How to use Desk"));
  expect(screen.getByText(/Describe the research goal and start a playbook/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Start with the research assistant" })).toHaveAttribute("href", "/app");
});

it("resets page help on navigation and states the scheduler prerequisite", () => {
  renderNavigation("/reports");
  fireEvent.click(screen.getByText("How to use Desk"));
  fireEvent.click(screen.getByRole("link", { name: "Automations" }));
  const summary = screen.getByText("How to use Automations");
  expect(summary.closest("details")).not.toHaveAttribute("open");
  fireEvent.click(summary);
  expect(screen.getByText(/local scheduler must be enabled/)).toBeVisible();
});

it("opens a labeled feature menu in compact mode and returns focus on Escape", () => {
  renderNavigation("/app", true);
  const trigger = screen.getByRole("button", { name: "Browse features" });
  fireEvent.click(trigger);
  const menu = screen.getByRole("navigation", { name: "Browse features" });
  expect(within(menu).getByText("Options")).toBeVisible();
  expect(within(menu).getByText("Automations")).toBeVisible();
  expect(within(menu).getByText("Settings")).toBeVisible();
  expect(within(menu).getAllByRole("link")).toHaveLength(10);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("navigation", { name: "Browse features" })).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
});

it("closes the feature menu after selecting a destination", () => {
  renderNavigation("/app", true);
  fireEvent.click(screen.getByRole("button", { name: "Browse features" }));
  const menu = screen.getByRole("navigation", { name: "Browse features" });
  fireEvent.click(within(menu).getByRole("link", { name: "Desk" }));
  expect(screen.queryByRole("navigation", { name: "Browse features" })).not.toBeInTheDocument();
  expect(screen.getByText("How to use Desk")).toBeInTheDocument();
});

it("hides page help on chat and charts and stays safe outside a router", () => {
  const chat = render(<MemoryRouter initialEntries={["/app"]}><PageHelp /></MemoryRouter>);
  expect(screen.queryByText(/How to use/)).not.toBeInTheDocument();
  chat.unmount();
  const charts = render(<MemoryRouter initialEntries={["/charts"]}><PageHelp /></MemoryRouter>);
  expect(screen.queryByText(/How to use/)).not.toBeInTheDocument();
  charts.unmount();
  expect(() => render(<PageHelp />)).not.toThrow();
  expect(screen.queryByText(/How to use/)).not.toBeInTheDocument();
});

it("shows page help on settings and options", () => {
  const settings = render(<MemoryRouter initialEntries={["/settings"]}><PageHelp /></MemoryRouter>);
  expect(screen.getByText("How to use Settings")).toBeInTheDocument();
  settings.unmount();
  render(<MemoryRouter initialEntries={["/options"]}><PageHelp /></MemoryRouter>);
  expect(screen.getByText("How to use Options")).toBeInTheDocument();
});

it("links paper accounts and explains completed-session simulation", () => {
  renderNavigation("/paper-trading");
  expect(screen.getByRole("link", { name: "Accounts" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(screen.getByText("How to use Accounts"));
  expect(screen.getByText(/Holdings, paper trades, personal strategy and trading runtime status/)).toBeVisible();
  expect(screen.getByText(/simulated paper accounts/)).toBeVisible();
});
