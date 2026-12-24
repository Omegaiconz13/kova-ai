import { render, screen } from "@testing-library/react";
import { DataProvenance } from "../DataProvenance";

describe("DataProvenance", () => {
  it("shows the source and an as-of time with a machine-readable dateTime", () => {
    const { container } = render(
      <DataProvenance source="backend" asOf="2026-12-24T14:32:05.000Z" label="Bars" />,
    );
    expect(screen.getByText("Bars")).toBeInTheDocument();
    expect(screen.getByText("Source: backend")).toBeInTheDocument();
    const time = container.querySelector("time");
    expect(time).not.toBeNull();
    expect(time).toHaveAttribute("dateTime", "2026-12-24T14:32:05.000Z");
    expect(time?.textContent).toMatch(/^as of /);
  });

  it("renders only what it has and nothing when empty", () => {
    const { container, rerender } = render(<DataProvenance source="local journal" />);
    expect(screen.getByText("Source: local journal")).toBeInTheDocument();
    expect(container.querySelector("time")).toBeNull();

    rerender(<DataProvenance asOf="2026-12-24T14:32:05.000Z" />);
    expect(container.querySelector("time")).not.toBeNull();

    rerender(<DataProvenance />);
    expect(container.firstChild).toBeNull();
  });

  it("marks the live dot as decorative", () => {
    const { container } = render(<DataProvenance source="stream" live />);
    const dot = container.querySelector("[data-data-provenance] > span[aria-hidden='true']");
    expect(dot).not.toBeNull();
  });
});
