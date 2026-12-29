import assert from "node:assert/strict";
import { test } from "node:test";
import { placePillPanel } from "../client/pill-placement.ts";

test("centers on the trigger, clamps the edges and opens toward available height", () => {
  const anchor = { x: 220, y: 640, width: 80, height: 28 };
  const centered = placePillPanel(anchor, 600, 720);
  assert.equal(centered.left + centered.width / 2, anchor.x + anchor.width / 2);
  assert.equal("bottom" in centered && centered.bottom, 88);
  assert.equal(centered.width, 360);
  assert.equal(placePillPanel(anchor, 600, 720, 420).width, 420);
  assert.equal(placePillPanel(anchor, 320, 720, 420).width, 304);
  const edge = placePillPanel({ ...anchor, x: 286, y: 24 }, 320, 720);
  assert.equal(edge.left + edge.width, 312);
  assert.equal("top" in edge && edge.top, 60);
  const compact = placePillPanel({ ...anchor, x: 120 }, 320, 720, 280);
  assert.equal(compact.width, 280);
  assert.equal(compact.left + compact.width / 2, 160);
});
