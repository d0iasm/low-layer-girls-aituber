/** Remembers which slash commands Discord already has, so that a restart need not send them again. */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const COMMAND_STATE_FILE = ".state/commands.json";
/** Registered again after this long, in case Discord lost the commands, such as after a new invite. */
const MAX_AGE_MS = 24 * 60 * 60_000;

/** Runs `register` unless the same commands were registered recently. Returns whether it ran. */
export async function registerWhenChanged(options: {
  statePath: string;
  /** Everything the registration depends on: the application, the server and the commands. */
  content: unknown;
  register: () => Promise<unknown>;
  now?: () => number;
}): Promise<boolean> {
  const now = options.now ?? Date.now;
  const hash = createHash("sha256").update(JSON.stringify(options.content)).digest("hex");
  try {
    const saved = JSON.parse(readFileSync(options.statePath, "utf8")) as { hash?: unknown; at?: unknown };
    const age = typeof saved.at === "number" ? now() - saved.at : Number.NaN;
    if (saved.hash === hash && age >= 0 && age < MAX_AGE_MS) {
      return false;
    }
  } catch {
    // Missing or damaged: register again.
  }
  await options.register();
  mkdirSync(dirname(options.statePath), { recursive: true });
  writeFileSync(options.statePath, JSON.stringify({ hash, at: now() }));
  return true;
}
