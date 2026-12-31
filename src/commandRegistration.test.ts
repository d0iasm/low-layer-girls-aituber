import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerWhenChanged } from "./commandRegistration.js";

test("registerWhenChanged skips known commands and retries after a change, a failure or a day", async () => {
  const folder = mkdtempSync(join(tmpdir(), "commands-"));
  const statePath = join(folder, "nested", "commands.json");
  let time = 1_000;
  let calls = 0;
  const run = (content: unknown, fail = false) =>
    registerWhenChanged({
      statePath,
      content,
      now: () => time,
      register: async () => {
        calls += 1;
        if (fail) {
          throw new Error("boom");
        }
      },
    });
  try {
    await assert.rejects(run(["join"], true), /boom/);
    assert.equal(await run(["join"]), true);
    assert.equal(await run(["join"]), false);
    assert.equal(await run(["join", "leave"]), true);
    time += 25 * 60 * 60_000;
    assert.equal(await run(["join", "leave"]), true);
    writeFileSync(statePath, "{broken");
    assert.equal(await run(["join", "leave"]), true);
    assert.equal(calls, 5);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
