import "dotenv/config";
import { loadConfig, redactConfigValues, type AppConfig } from "./config.js";
import { startBot } from "./discord.js";
import { formatLogLine } from "./voiceLogger.js";

let loadedConfig: AppConfig | undefined;

async function main(): Promise<void> {
  const config = loadConfig();
  loadedConfig = config;
  const bot = await startBot(config);

  let exiting = false;
  const handleSignal = (signal: NodeJS.Signals): void => {
    if (exiting) {
      return;
    }
    exiting = true;
    console.log(formatLogLine("BOT", `received ${signal}, shutting down`));
    void bot
      .shutdown()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        const message = redactConfigValues(String(error), loadedConfig);
        console.error(formatLogLine("ERROR", `shutdown failed: ${message}`));
        process.exit(1);
      });
  };

  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);
}

void main().catch((error: unknown) => {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = redactConfigValues(rawMessage, loadedConfig);
  console.error(formatLogLine("ERROR", `startup failed: ${message}`));
  process.exit(1);
});
