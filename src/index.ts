import "dotenv/config";
import { loadConfig, redactConfigValues, type AppConfig } from "./config.js";
import { createDebugLogStore, installConsoleCapture } from "./debugLog.js";
import { startDebugServer, type DebugServerHandle } from "./debugServer.js";
import { startBot } from "./discord.js";
import { formatLogLine } from "./voiceLogger.js";

let loadedConfig: AppConfig | undefined;

// Capture from the very first line so the debug view also shows startup logs.
const debugLogStore = createDebugLogStore();
installConsoleCapture(debugLogStore);

async function startDebugView(config: AppConfig): Promise<DebugServerHandle | undefined> {
  if (config.debugWebPort === 0) {
    return undefined;
  }
  try {
    const server = await startDebugServer({ store: debugLogStore, port: config.debugWebPort });
    console.log(formatLogLine("BOT", `debug view listening on ${server.url} (this machine only)`));
    return server;
  } catch (error: unknown) {
    // The debug view is optional: the bot keeps running without it.
    const message = redactConfigValues(String(error), config);
    console.log(formatLogLine("WARN", `debug view disabled: ${message}`));
    return undefined;
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  loadedConfig = config;
  const debugServer = await startDebugView(config);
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
      .then(() => debugServer?.close())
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
