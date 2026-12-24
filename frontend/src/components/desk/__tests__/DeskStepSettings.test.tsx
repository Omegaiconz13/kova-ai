import { validStepSettings } from "../DeskStepSettings";
import type { DeskHandoff, DeskNode } from "../types";

const source: DeskNode = { node_id: "macro", kind: "role" };

function review(handoff: Partial<DeskHandoff>): DeskNode {
  return {
    node_id: "review", kind: "role",
    handoffs: [{ source: "macro", path: "metrics.json", copy_to: "metrics.json", execution: false, ...handoff }],
  };
}

it.each([
  ["path", " /etc/passwd"], ["path", " C:/foo"], ["path", "/etc/passwd"], ["path", "C:/foo"],
  ["path", "metrics.json "], ["path", "metrics.json\\x"],
  ["copy_to", " /etc/passwd"], ["copy_to", " C:/foo"],
] as const)("rejects unsafe handoff %s %j", (field, value) => {
  const handoff = field === "path" ? { path: value } : { copy_to: value };
  expect(validStepSettings(review(handoff), [source])).toBe(false);
});

it.each(["metrics.json", "inputs/metrics.json", "*"])("accepts relative handoff path %s", (path) => {
  expect(validStepSettings(review({ path }), [source])).toBe(true);
});
