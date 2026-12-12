import assert from "node:assert/strict";
import { test } from "node:test";
import { readDelegation } from "../server/delegation.ts";
import { delegationRead } from "../shared/delegation.ts";

const attempt = "a".repeat(32);
const row = { task: "good", title: "Work package", attempt, stage: "integrated", evidence: "task/record",
  agentId: "agent", workspaceId: "workspace", archiveable: true, archived: true,
  archive_receipt: { archived: true } };

test("delegation v1 ignores archive receipts and isolates foreign, malformed and inaccessible rows", async () => {
  const observed: string[] = [];
  const agents: Parameters<typeof readDelegation>[2] = { ref: id => ({
    address: { serverId: id === "other-daemon" ? "foreign" : "local", agentId: id },
    refresh: async () => {
      observed.push(id);
      if (id === "denied") throw Error("Access denied");
      return { agent: { id, workspaceId: "workspace", status: "idle",
        labels: { "trellis.attempt": attempt }, archivedAt: id === "archived" ? "2026-12-12T00:00:00Z" : null } };
    },
  }) };
  const result = delegationRead.output.parse(await readDelegation({ version: 1, rows: [
    row, { ...row, task: "old attempt", attempt: "b".repeat(32) },
    { ...row, task: "archived", agentId: "archived", archived: false },
    { ...row, task: "wrong workspace", workspaceId: "wrong" },
    { ...row, task: "foreign row", serverId: "foreign" },
    { ...row, task: "foreign address", agentId: "other-daemon" },
    { ...row, task: "denied", agentId: "denied" },
    { ...row, stage: "legacy-invalid" },
  ] }, "local", agents));
  assert.deepEqual(observed, ["agent", "archived", "denied"]);
  assert(result.rows.every(row => !row.archiveable));
  assert.deepEqual(result.rows.map(row => [row.task, row.agentId, row.archived]), [
    ["good", "agent", false], ["old attempt", null, false], ["archived", null, true], ["wrong workspace", null, false],
    ["foreign row", null, false], ["foreign address", null, false], ["denied", null, false],
  ]);
});
