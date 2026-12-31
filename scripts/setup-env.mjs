// Interactively collects credentials and stores them in .env (mode 0600).
// Secrets are never echoed or printed. Only talks to the Discord and Gemini APIs to verify them.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV_PATH = join(ROOT, ".env");
const TEMP_PATH = join(ROOT, ".env.tmp");
const DISCORD_API = "https://discord.com/api/v10";
const GEMINI_API = "https://generativelanguage.googleapis.com/v1beta";
const ADMINISTRATOR = 1n << 3n;
const REQUIRED_PERMISSIONS = [
  ["チャンネルを見る", 1n << 10n],
  ["メッセージを送信", 1n << 11n],
  ["接続", 1n << 20n],
  ["発言", 1n << 21n],
];
const BOT_PERMISSIONS = REQUIRED_PERMISSIONS.reduce((bits, [, bit]) => bits | bit, 0n);
const REQUEST_TIMEOUT_MS = 15_000;

class SetupCancelled extends Error {}

function prompt(label, { hidden = false } = {}) {
  const { stdin, stdout } = process;
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      if (error) {
        reject(error);
      } else {
        resolve(value.trim());
      }
    };
    const onData = (chunk) => {
      // Drop escape sequences such as arrow keys and bracketed-paste markers.
      const text = chunk.replace(/\x1b\[[0-9;]*[A-Za-z~]/g, "");
      for (const char of text) {
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\x03" || char === "\x04") {
          finish(new SetupCancelled());
          return;
        }
        if (char === "\x7f" || char === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            if (!hidden) {
              stdout.write("\b \b");
            }
          }
        } else if (char === "\x15") {
          if (!hidden) {
            stdout.write("\b \b".repeat(value.length));
          }
          value = "";
        } else if (char >= " ") {
          value += char;
          if (!hidden) {
            stdout.write(char);
          }
        }
      }
    };
    stdout.write(label);
    stdin.setEncoding("utf8");
    stdin.setRawMode(true);
    stdin.on("data", onData);
    stdin.resume();
  });
}

async function getJson(url, headers) {
  let response;
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new Error("接続できませんでした。ネットワークを確認してください。");
  }
  if (!response.ok) {
    throw new Error(`認証または取得に失敗しました (HTTP ${response.status})。`);
  }
  return response.json();
}

function readEnvValue(text, key) {
  return text.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1].trim() ?? "";
}

function setEnvValue(text, key, value) {
  const pattern = new RegExp(`^${key}=.*$`, "m");
  const line = `${key}=${value}`;
  if (pattern.test(text)) {
    return text.replace(pattern, () => line);
  }
  return `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`;
}

function missingPermissions(guild) {
  const granted = BigInt(guild.permissions);
  if (granted & ADMINISTRATOR) {
    return [];
  }
  return REQUIRED_PERMISSIONS.filter(([, bit]) => !(granted & bit)).map(([name]) => name);
}

async function askSecret(name, current, verify) {
  for (;;) {
    const hint = current ? "（Enterのみで保存済みの値を使用）" : "";
    const value = (await prompt(`${name}${hint}: `, { hidden: true })) || current;
    if (!/^[A-Za-z0-9._-]+$/.test(value)) {
      console.log("  空、または使えない文字が含まれています。もう一度貼り付けてください。");
      continue;
    }
    try {
      return { value, result: await verify(value) };
    } catch (error) {
      console.log(`  ${error.message}`);
    }
  }
}

async function chooseGuild(headers, clientId, current) {
  const inviteUrl =
    `https://discord.com/oauth2/authorize?client_id=${clientId}` +
    `&permissions=${BOT_PERMISSIONS}&scope=bot%20applications.commands`;
  console.log(`\nBotをサーバーに招待するURL（招待済みなら不要）:\n  ${inviteUrl}\n`);
  for (;;) {
    let guilds;
    try {
      guilds = await getJson(`${DISCORD_API}/users/@me/guilds`, headers);
    } catch (error) {
      console.log(`  サーバー一覧: ${error.message}`);
      await prompt("Enterで再試行します: ");
      continue;
    }
    if (guilds.length === 0) {
      await prompt("Botはまだどのサーバーにもいません。上のURLで招待してからEnterを押してください: ");
      continue;
    }
    console.log("使用するサーバー:");
    guilds.forEach((guild, index) => {
      console.log(`  ${index + 1}) ${guild.name}${guild.id === current ? "（現在の設定）" : ""}`);
    });
    const answer = await prompt("番号を入力（Enterのみで一覧を再取得）: ");
    const selected = /^\d+$/.test(answer) ? guilds[Number(answer) - 1] : undefined;
    if (!selected) {
      continue;
    }
    const missing = missingPermissions(selected);
    if (missing.length === 0) {
      console.log("  サーバー全体の権限: OK");
      return selected;
    }
    console.log(`  Botに足りない権限: ${missing.join("、")}`);
    await prompt("上の招待URLをもう一度開いて同じサーバーで承認し、Enterを押してください: ");
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("ターミナルから直接実行してください。");
  }
  let env = readFileSync(existsSync(ENV_PATH) ? ENV_PATH : join(ROOT, ".env.example"), "utf8");

  console.log("認証情報を .env に保存します。トークンとAPIキーは入力しても画面に表示されません。\n");
  console.log("Discord Bot Token: https://discord.com/developers/applications → 対象アプリ → Bot → Reset Token");
  const discord = await askSecret("DISCORD_TOKEN", readEnvValue(env, "DISCORD_TOKEN"), (token) =>
    getJson(`${DISCORD_API}/oauth2/applications/@me`, { Authorization: `Bot ${token}` }),
  );
  console.log(`  確認できました: ${discord.result.name}`);
  const guild = await chooseGuild(
    { Authorization: `Bot ${discord.value}` },
    discord.result.id,
    readEnvValue(env, "DISCORD_GUILD_ID"),
  );

  console.log("\nGemini APIキー: https://aistudio.google.com/apikey");
  const gemini = await askSecret("GEMINI_API_KEY", readEnvValue(env, "GEMINI_API_KEY"), (key) =>
    getJson(`${GEMINI_API}/models?pageSize=1`, { "x-goog-api-key": key }),
  );
  console.log("  確認できました。");

  env = setEnvValue(env, "DISCORD_TOKEN", discord.value);
  env = setEnvValue(env, "DISCORD_CLIENT_ID", discord.result.id);
  env = setEnvValue(env, "DISCORD_GUILD_ID", guild.id);
  env = setEnvValue(env, "GEMINI_API_KEY", gemini.value);
  // Write to a fresh 0600 file and rename, so .env is never partial or readable by others.
  rmSync(TEMP_PATH, { force: true });
  try {
    writeFileSync(TEMP_PATH, env, { mode: 0o600, flag: "wx" });
    renameSync(TEMP_PATH, ENV_PATH);
  } finally {
    rmSync(TEMP_PATH, { force: true });
  }
  console.log(`\n保存しました: ${ENV_PATH}（自分だけが読み書き可能）`);
}

main().catch((error) => {
  if (error instanceof SetupCancelled) {
    console.log("中止しました。何も保存していません。");
  } else {
    console.error(`エラー: ${error.message}`);
  }
  process.exitCode = 1;
});
