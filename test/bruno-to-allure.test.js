#!/usr/bin/env node
/* global require, process, __dirname, console */
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const fixture = path.join(root, "test", "fixtures", "v4-bruno-report.json");
const collectionDir = path.join(root, "test", "fixtures", "smoke-collection");
const converter = path.join(root, "scripts", "tools", "bruno-to-allure.js");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "bruno-to-allure-v4-"));

try {
  const run = spawnSync(process.execPath, [converter, fixture, outDir, "smoke-collection", collectionDir], {
    encoding: "utf8",
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

  const resultFiles = fs.readdirSync(outDir).filter((file) => file.endsWith("-result.json"));
  assert.equal(resultFiles.length, 2);

  const results = Object.fromEntries(
    resultFiles.map((file) => {
      const result = JSON.parse(fs.readFileSync(path.join(outDir, file), "utf8"));
      return [result.name, result];
    })
  );

  const passed = results["Get Status"];
  assert.equal(passed.status, "passed");
  assert.ok(passed.labels.some((label) => label.name === "suite" && label.value === "smoke-collection"));
  assert.ok(passed.labels.some((label) => label.name === "subSuite" && label.value === "folder-a"));
  assert.deepEqual(
    passed.labels.filter((label) => ["component", "module", "feature", "severity"].includes(label.name)),
    [
      { name: "component", value: "Authorization" },
      { name: "module", value: "Login" },
      { name: "feature", value: "Login by password" },
      { name: "severity", value: "critical" }
    ]
  );
  assert.equal(passed.parameters.find((parameter) => parameter.name === "Method").value, "GET");

  const failed = results["Get JSON"];
  assert.equal(failed.status, "failed");
  assert.match(failed.statusDetails.message, /status is 200/);
  assert.match(failed.statusDetails.trace, /expected 503 to equal 200/);
  assert.equal(failed.steps.find((step) => step.name === "status is 200").status, "failed");

  assert.ok(!passed.steps.some((step) => step.attachments));
  const attachments = failed.steps.flatMap((step) => step.attachments || []);
  assert.deepEqual(attachments.map((a) => a.name), ["Request", "Response"]);
  const response = JSON.parse(fs.readFileSync(path.join(outDir, attachments[1].source), "utf8"));
  assert.equal(response.status, 503);
  assert.equal(response.headers["content-type"], "text/html");
  assert.match(response.responseBody, /503 Service Temporarily Unavailable/);

  assert.equal(fs.readdirSync(outDir).filter((f) => f.endsWith("-container.json")).length, 0);
  assert.equal(fs.readdirSync(outDir).filter((f) => f !== "executor.json").length, 4);

  const debugDir = fs.mkdtempSync(path.join(os.tmpdir(), "bruno-to-allure-debug-"));
  try {
    const debugRun = spawnSync(process.execPath, [converter, fixture, debugDir, "smoke-collection"], {
      encoding: "utf8",
      env: { ...process.env, DEBUG_HTTP_MODE: "true" },
    });
    assert.equal(debugRun.status, 0, `${debugRun.stdout}\n${debugRun.stderr}`);
    assert.equal(
      fs.readdirSync(debugDir).filter((f) => /-(request|response)\.json$/.test(f)).length,
      4
    );
  } finally {
    fs.rmSync(debugDir, { recursive: true, force: true });
  }
  assert.ok(fs.existsSync(path.join(outDir, "executor.json")));

  // Starts are spaced by runDuration (seconds, includes script waits), else by responseTime.
  const convertTimings = (extra) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bruno-to-allure-timing-"));
    try {
      const report = path.join(dir, "report.json");
      const requests = [100, 200, 300].map((responseTime, i) => (
        { name: `r${i}`, path: `r${i}`, status: "pass", response: { status: 200, responseTime }, ...extra }
      ));
      fs.writeFileSync(report, JSON.stringify({ results: requests }));
      const timingRun = spawnSync(process.execPath, [converter, report, dir, "timing"], { encoding: "utf8" });
      assert.equal(timingRun.status, 0, `${timingRun.stdout}\n${timingRun.stderr}`);
      return fs.readdirSync(dir)
        .filter((f) => f.endsWith("-result.json"))
        .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))
        .sort((a, b) => a.name.localeCompare(b.name));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const gaps = (timed) => timed.slice(1).map((r, i) => r.start - timed[i].start);

  const waited = convertTimings({ runDuration: 5 });
  const now = Date.now();
  assert.ok(gaps(waited).every((gap) => gap >= 5000), `gaps: ${gaps(waited)}`);
  assert.ok(waited.every((r) => r.stop <= now));
  assert.deepEqual(waited.map((r) => r.stop - r.start), [100, 200, 300]);

  const plain = convertTimings({});
  assert.deepEqual(gaps(plain), [101, 201]);
  assert.deepEqual(plain.map((r) => r.stop - r.start), [100, 200, 300]);

  // The fixture has fractional runDuration values; Allure timestamps must stay whole milliseconds.
  assert.ok(Object.values(results).every((r) => Number.isInteger(r.start) && Number.isInteger(r.stop)));

  console.log("Bruno V4 JSON-to-Allure conversion test passed");
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
