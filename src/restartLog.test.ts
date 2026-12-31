import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatConversationPrompt } from "./responder.js";
import { formatRestartEvent, startRestartLog, type GitHistory } from "./restartLog.js";

const A = "a".repeat(40);

test("startRestartLog reports downtime, merges a series and survives a crash or damaged state", async () => {
  const folder = mkdtempSync(join(tmpdir(), "restart-"));
  const statePath = join(folder, "nested", "restart.json");
  let time = Date.parse("2026-12-31T13:00:00Z");
  let commit = A;
  const bases: string[] = [];
  const git: GitHistory = {
    head: async () => commit,
    subjectsSince: async (base) => {
      bases.push(base);
      return base === commit ? [] : ["Fix the voice"];
    },
  };
  const start = () =>
    startRestartLog({
      statePath,
      git,
      now: () => new Date(time),
      onError: (error) => assert.fail(String(error)),
    });
  try {
    let log = await start();
    assert.match(formatRestartEvent(log.event), /起動した。前にいつ止まったかの記録はない$/);

    time += 60 * 60_000;
    log.stop();
    time += 5_000;
    commit = "b".repeat(40);
    log = await start();
    assert.equal(log.event.count, 1);
    assert.equal(
      formatRestartEvent(log.event),
      "あなた（ノア）は再起動した。23:00:00 に止まり、約 5 秒後に起き直した。プログラムの変更（開発記録の件名、新しい順）: Fix the voice",
    );

    // Shortly after, without a clean stop: same series, still compared with the first version.
    time += 120_000;
    const crashed = await start();
    assert.equal(crashed.event.count, 2);
    assert.equal(bases.at(-1), A);
    assert.match(formatRestartEvent(crashed.event), /ごろ予期せず止まり、約 2 分後.*2 回目/);

    // Much later: a new series, compared with the version that ran last.
    time += 60 * 60_000;
    crashed.stop();
    log.stop();
    const later = await start();
    assert.equal(later.event.count, 1);
    assert.match(formatRestartEvent(later.event), /プログラムの変更はない$/);
    later.stop();

    writeFileSync(statePath, "{broken");
    const recovered = await start();
    assert.equal(recovered.event.previous, null);
    recovered.stop();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("formatRestartEvent keeps the list of changes short", () => {
  const at = new Date("2026-12-31T13:00:00Z");
  const changes = Array.from({ length: 9 }, (_, index) => `change${index}`);
  const text = formatRestartEvent({ at, previous: { stoppedAt: at, cleanly: true }, count: 1, changes });
  assert.match(text, /change5 \/ ほか 3 件$/);
  assert.doesNotMatch(text, /change6/);
});

test("formatConversationPrompt shows the event once, in time order, and admits a missing past", () => {
  const entry = (iso: string, text: string) => ({ speakerName: "A", text, timestamp: new Date(iso) });
  const before = entry("2026-12-31T12:59:00Z", "まえ");
  const after = entry("2026-12-31T13:01:00Z", "あと");
  const event = { at: new Date("2026-12-31T13:00:00Z"), text: "再起動した" };
  const render = (entries: (typeof before)[], now = "2026-12-31T13:02:00Z") =>
    formatConversationPrompt(
      entries, [after], new Date(now), null, 450, undefined, null, undefined, undefined, undefined, event,
    );
  assert.match(
    render([before, after]),
    /\[21:59:00\] A: まえ\n\[22:00:00\] （出来事）再起動した\n\[22:01:00\] A: あと/,
  );
  assert.match(render([after]), /（出来事）再起動した。これより前の会話は、この会話ログには残っていない\n/);
  assert.equal(render([before, after]).match(/（出来事）/g)?.length, 1);
  assert.match(render([after], "2026-12-31T15:30:00Z"), /\[2026年12月31日木曜日 22:00:00\] （出来事）/);
});
