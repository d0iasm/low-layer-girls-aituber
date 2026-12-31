import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CODE_LANGUAGES,
  CODE_PROGRAMS,
  DEFAULT_PROGRAMS_DIR,
  loadCodePrograms,
  programPath,
  type CodeLanguage,
  type CodeProgramEntry,
} from "./codePrograms.js";

// Every program the avatar shows is really built and run here, and its output compared.

const TOOLS: Record<CodeLanguage, string[]> = {
  asm: ["as", "ld"],
  c: ["cc"],
  rust: ["rustc"],
  python: ["python3"],
  javascript: [process.execPath],
};

function hasTool(tool: string): boolean {
  return spawnSync(tool, ["--version"], { stdio: "ignore" }).error === undefined;
}

function run(entry: CodeProgramEntry, workDir: string): string {
  const source = programPath(entry);
  const binary = join(workDir, "program");
  const options = { encoding: "utf8", timeout: 60_000, cwd: workDir } as const;
  switch (entry.language) {
    case "asm": {
      const object = join(workDir, "program.o");
      execFileSync("as", ["--fatal-warnings", "-o", object, source], options);
      execFileSync("ld", ["-o", binary, object], options);
      return execFileSync(binary, [], options);
    }
    case "c":
      execFileSync("cc", ["-std=c11", "-Wall", "-Wextra", "-Werror", "-o", binary, source], options);
      return execFileSync(binary, [], options);
    case "rust":
      execFileSync("rustc", ["--edition", "2021", "-D", "warnings", "-o", binary, source], options);
      return execFileSync(binary, [], options);
    case "python":
      return execFileSync("python3", ["-I", source], options);
    case "javascript":
      return execFileSync(process.execPath, [source], options);
  }
}

test("the program list names every file in programs/, and every language has a program", () => {
  const listed = CODE_PROGRAMS.map((entry) => entry.file).sort();
  assert.deepEqual(readdirSync(DEFAULT_PROGRAMS_DIR).sort(), listed);
  assert.equal(new Set(CODE_PROGRAMS.map((entry) => entry.id)).size, CODE_PROGRAMS.length);
  for (const language of CODE_LANGUAGES) {
    assert.ok(CODE_PROGRAMS.some((entry) => entry.language === language.id), language.id);
  }
  const loaded = loadCodePrograms();
  assert.equal(loaded.length, CODE_PROGRAMS.length);
  for (const program of loaded) {
    assert.ok(program.lines.length >= 5, program.id);
    for (const line of program.lines) {
      assert.ok(line.length <= 100 && !line.includes("\t") && line === line.trimEnd(), `${program.id}: ${line}`);
    }
  }
});

for (const entry of CODE_PROGRAMS) {
  const missing = process.platform !== "linux" || process.arch !== "x64"
    ? entry.language === "asm" ? "needs Linux x86-64" : undefined
    : undefined;
  const absent = TOOLS[entry.language].filter((tool) => !hasTool(tool));
  const skip = missing ?? (absent.length > 0 ? `not installed: ${absent.join(", ")}` : false);
  test(`${entry.file} builds, runs and prints what the list says`, { skip }, () => {
    const workDir = mkdtempSync(join(tmpdir(), "noa-program-"));
    try {
      assert.equal(run(entry, workDir), entry.output);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });
}
