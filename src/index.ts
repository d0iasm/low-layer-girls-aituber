import "dotenv/config";
import { dirname, resolve } from "node:path";
import { loadConfig, redactConfigValues, type AppConfig } from "./config.js";
import { createAsmStream, type AsmStream } from "./asmStream.js";
import { AVATAR_PLACEHOLDER_FILE, AVATAR_STATE_FILE, createAvatarFeed } from "./avatarFeed.js";
import { createClaudeRequests, type ClaudeRequests } from "./claudeRequests.js";
import { createClaudeStatus, type ClaudeStatus } from "./claudeStatus.js";
import { createContextView, type ContextView } from "./contextView.js";
import { createDebugLogStore, installConsoleCapture } from "./debugLog.js";
import { startDebugServer, type DebugServerHandle } from "./debugServer.js";
import { startBot } from "./discord.js";
import {
  RESTART_STATE_FILE,
  createGitHistory,
  formatRestartEvent,
  startRestartLog,
} from "./restartLog.js";
import { formatLogLine } from "./voiceLogger.js";
import { createBrowserMonitor } from "./webResearch.js";

let loadedConfig: AppConfig | undefined;

// Capture from the very first line so the debug view also shows startup logs.
const debugLogStore = createDebugLogStore();
installConsoleCapture(debugLogStore);
const avatarFeed = createAvatarFeed();
let asmStream: AsmStream | undefined;
const browserMonitor = createBrowserMonitor();
let contextView: ContextView | undefined;
let claudeStatus: ClaudeStatus | undefined;
let claudeRequests: ClaudeRequests | undefined;

async function startDebugView(config: AppConfig): Promise<DebugServerHandle | undefined> {
  if (config.debugWebPort === 0) {
    return undefined;
  }
  try {
    const modelPath = resolve(config.avatarVrmPath);
    const server = await startDebugServer({
      store: debugLogStore,
      port: config.debugWebPort,
      ...(config.browserExecutablePath === null ? {} : { browser: browserMonitor }),
      ...(contextView ? { context: contextView } : {}),
      ...(claudeStatus ? { claudeStatus } : {}),
      ...(claudeRequests ? { claudeRequests } : {}),
      avatar: {
        feed: avatarFeed,
        ...(asmStream ? { asm: asmStream } : {}),
        // The stand-in is used only until the real model file exists.
        modelPaths: [modelPath, resolve(dirname(modelPath), AVATAR_PLACEHOLDER_FILE)],
      },
    });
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
  claudeStatus = createClaudeStatus({
    dir: resolve(config.claudeStatusDir),
    redact: (text) => redactConfigValues(text, config),
  });
  // Without anyone on the allow list the AI is not told that requests exist.
  if (config.claudeRequestUserIds.size > 0) {
    claudeRequests = createClaudeRequests({
      dir: resolve(config.claudeRequestDir),
      allowedUserIds: config.claudeRequestUserIds,
      redact: (text) => redactConfigValues(text, config),
      onEvent: (message) => console.log(formatLogLine("CLAUDE", message)),
    });
  }
  // Without the debug view there is no avatar, and so no stage effect to tell the AI about.
  if (config.debugWebPort !== 0) {
    // Only the debug view reads it, so without the view nothing is recorded.
    contextView = createContextView({ redact: (text) => redactConfigValues(text, config) });
    asmStream = createAsmStream({
      feed: avatarFeed,
      statePath: resolve(dirname(resolve(config.avatarVrmPath)), AVATAR_STATE_FILE),
    });
  }
  const debugServer = await startDebugView(config);
  const restartLog = await startRestartLog({
    statePath: resolve(RESTART_STATE_FILE),
    git: createGitHistory(process.cwd()),
    onError: (error) => {
      const message = redactConfigValues(String(error), config);
      console.log(formatLogLine("WARN", `restart time could not be saved: ${message}`));
    },
  });
  const restartText = formatRestartEvent(restartLog.event);
  console.log(formatLogLine("EVENT", redactConfigValues(restartText, config)));
  const bot = await startBot(config, {
    avatarFeed,
    browserMonitor,
    ...(asmStream ? { asmStream } : {}),
    restartEvent: { at: restartLog.event.at, text: restartText },
    ...(contextView ? { contextView } : {}),
    claudeStatus,
    ...(claudeRequests ? { claudeRequests } : {}),
  });

  let exiting = false;
  const handleSignal = (signal: NodeJS.Signals): void => {
    if (exiting) {
      return;
    }
    exiting = true;
    restartLog.stop();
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
