import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GOLDEN_DIR,
  GOLDEN_SCENES,
  chromiumArgs,
  loadPlaywright,
  renderScenePng,
  renderAutomateCliPng,
  comparePngBuffers,
} from "./capture_golden.mjs";
import { resolveChromiumLaunchOpts } from "../cli/lib/worker.js";

const pw = loadPlaywright();
const skip = pw ? false : "playwright is not installed";

let browser;
test.before(async () => {
  if (pw) {
    browser = await pw.chromium.launch(resolveChromiumLaunchOpts(pw.chromium, chromiumArgs()));
  }
});
test.after(async () => {
  if (browser) await browser.close();
});

for (const scene of GOLDEN_SCENES) {
  test(`golden parity: ${scene.name} (max_abs_diff === 0)`, { skip }, async () => {
    const goldenPath = path.join(GOLDEN_DIR, `${scene.name}.png`);
    assert.ok(fs.existsSync(goldenPath), `Missing golden image: ${goldenPath}`);
    const expected = fs.readFileSync(goldenPath);
    const actual = await renderScenePng(browser, scene);
    const cmp = await comparePngBuffers(browser, expected, actual);
    assert.equal(cmp.wA, cmp.wB, `width mismatch for ${scene.name}`);
    assert.equal(cmp.hA, cmp.hB, `height mismatch for ${scene.name}`);
    assert.equal(
      cmp.maxAbsDiff,
      0,
      `pixel drift in ${scene.name}: maxAbsDiff=${cmp.maxAbsDiff}, diffPixels=${cmp.diffPixels}`
    );
  });
}

test("golden parity: 07_automate via scripts/bendr-render.js (max_abs_diff === 0)", { skip }, async () => {
  const goldenPath = path.join(GOLDEN_DIR, "07_automate.png");
  assert.ok(fs.existsSync(goldenPath), `Missing golden image: ${goldenPath}`);
  const expected = fs.readFileSync(goldenPath);
  const tmpOut = path.join(os.tmpdir(), `bendr-golden-07-${Date.now()}.png`);
  try {
    const actual = renderAutomateCliPng(tmpOut);
    const cmp = await comparePngBuffers(browser, expected, actual);
    assert.equal(cmp.wA, cmp.wB, "width mismatch for 07_automate");
    assert.equal(cmp.hA, cmp.hB, "height mismatch for 07_automate");
    assert.equal(
      cmp.maxAbsDiff,
      0,
      `pixel drift in 07_automate: maxAbsDiff=${cmp.maxAbsDiff}, diffPixels=${cmp.diffPixels}`
    );
  } finally {
    try { fs.unlinkSync(tmpOut); } catch (_) {}
  }
});
