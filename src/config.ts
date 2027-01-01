import {
  DEFAULT_GEMINI_REPLY_MODEL,
  DEFAULT_REPLY_DEBOUNCE_MS,
  DEFAULT_REPLY_MAX_WAIT_MS,
  DEFAULT_REPLY_PROMPT_PATH,
} from "./responder.js";
import { DEFAULT_AVATAR_VRM_PATH } from "./avatarFeed.js";
import { DEFAULT_CLAUDE_REQUEST_DIR } from "./claudeRequests.js";
import { DEFAULT_CLAUDE_STATUS_DIR } from "./claudeStatus.js";
import { DEFAULT_DEBUG_WEB_PORT } from "./debugServer.js";
import { DEFAULT_SHARE_DIR } from "./fileShare.js";
import { findBrowserExecutable } from "./webBrowser.js";
import {
  DEFAULT_BROWSE_MAX_SECONDS,
  DEFAULT_BROWSE_MAX_STEPS,
  DEFAULT_BROWSER_SEARCH_URL,
} from "./webResearch.js";
import {
  DEFAULT_GEMINI_MEMORY_MODEL,
  DEFAULT_MEMORY_DIR,
  DEFAULT_MEMORY_IDLE_SECONDS,
  DEFAULT_MEMORY_MAX_CHARS,
} from "./memory.js";
import {
  DEFAULT_GEMINI_TTS_MODEL,
  DEFAULT_GEMINI_TTS_VOICE,
  DEFAULT_TTS_LEAD_IN_MS,
  DEFAULT_TTS_VOLUME_PERCENT,
} from "./speaker.js";
import { DEFAULT_GEMINI_LIVE_MODEL } from "./liveSession.js";
import { DEFAULT_GEMINI_LANGUAGE_CODES, DEFAULT_GEMINI_MODEL } from "./transcriber.js";
import {
  DEFAULT_VOICE_BARGE_IN_MS,
  DEFAULT_VOICE_HOLD_MAX_MS,
  DEFAULT_VOICE_QUIET_GAP_MS,
} from "./voiceFloor.js";

export interface AppConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string;
  discordVoiceChannelId: string | undefined;
  discordLogChannelId: string | undefined;
  /** Text channels whose posts the AI may refer to; empty means every channel of the guild it can see. */
  discordChatChannelIds: string[];
  autoJoinVoice: boolean;
  geminiApiKey: string;
  /**
   * How the AI talks: "pipeline" transcribes, decides on a reply in text and synthesizes it;
   * "live" sends the voices to the Gemini Live API and plays the voice it answers with.
   */
  voiceMode: VoiceMode;
  /** Model of the "live" voice mode. */
  geminiLiveModel: string;
  /** Lets the live model stay silent when it is not spoken to (only some models take it). */
  geminiLiveProactiveAudio: boolean;
  /** Tokens the live model may think with before it answers; null leaves the model's default. */
  geminiLiveThinkingBudget: number | null;
  /** The rules the live model talks by; it takes the place of the reply prompt there. */
  livePromptPath: string;
  geminiModel: string;
  geminiReplyModel: string;
  geminiTtsModel: string;
  geminiTtsVoice: string;
  /** Playback volume of the synthesized voice; 100 is the level the TTS model produces. */
  ttsVolumePercent: number;
  /** Silence played before each reply so listeners do not lose its first syllable. */
  ttsLeadInMs: number;
  geminiLanguageCodes: string[];
  replyDebounceMs: number;
  replyMaxWaitMs: number;
  voiceQuietGapMs: number;
  voiceHoldMaxMs: number;
  voiceBargeInMs: number;
  characterPromptPath: string;
  replyPromptPath: string;
  /** Folder whose files the AI may post to the chat. */
  shareDir: string;
  /** The Chrome the AI reads web pages with; null when there is none or it is turned off. */
  browserExecutablePath: string | null;
  /** The search page, with `{query}` where the words go. */
  browserSearchUrl: string;
  browseMaxSteps: number;
  browseMaxSeconds: number;
  /** Folder of the long-term memory: the journal of what was said and what was consolidated from it. */
  memoryDir: string;
  /** Size of the consolidated memory in the reply prompt, in characters; 0 turns the memory off. */
  memoryMaxChars: number;
  /** How long nobody must have spoken before older talk is consolidated. */
  memoryIdleSeconds: number;
  /** Model that consolidates the memory. */
  geminiMemoryModel: string;
  /** Folder where the Claude sessions working on the project write what they are doing. */
  claudeStatusDir: string;
  /** Folder where requests that the AI passes on to Claude are written. */
  claudeRequestDir: string;
  /** Discord user ids of the people whose voice may ask the AI to pass a request on to Claude. */
  claudeRequestUserIds: Set<string>;
  speakerMap: Map<string, string>;
  silenceTimeoutMs: number;
  debugVoice: boolean;
  /** Port of the loopback-only debug web view; 0 disables it. */
  debugWebPort: number;
  /** VRM model shown in the debug web view. */
  avatarVrmPath: string;
}

export type VoiceMode = "pipeline" | "live";
export const DEFAULT_LIVE_PROMPT_PATH = "prompts/live.md";

export function parseVoiceMode(raw: string | undefined): VoiceMode {
  const value = raw?.trim().toLowerCase() ?? "";
  if (value === "" || value === "pipeline") {
    return "pipeline";
  }
  if (value === "live") {
    return "live";
  }
  throw new Error('Invalid VOICE_MODE. Expected "pipeline" or "live".');
}

const DEFAULT_SILENCE_TIMEOUT_MS = 500;
const MIN_SILENCE_TIMEOUT_MS = 100;
const MAX_SILENCE_TIMEOUT_MS = 30_000;
const MIN_REPLY_DEBOUNCE_MS = 100;
const MAX_REPLY_DEBOUNCE_MS = 30_000;
const MIN_REPLY_MAX_WAIT_MS = 500;
const MAX_REPLY_MAX_WAIT_MS = 60_000;
const MIN_VOICE_QUIET_GAP_MS = 100;
const MAX_VOICE_QUIET_GAP_MS = 5_000;
const MIN_VOICE_HOLD_MAX_MS = 500;
const MAX_VOICE_HOLD_MAX_MS = 30_000;
const MIN_VOICE_BARGE_IN_MS = 0;
const MAX_VOICE_BARGE_IN_MS = 5_000;
const DEFAULT_CHARACTER_PROMPT_PATH = "prompts/character.md";

/** A comma-separated list of Discord user ids. Anything that is not an id is an error, not a name. */
export function parseUserIds(name: string, raw: string | undefined): Set<string> {
  const ids = new Set<string>();
  for (const part of (raw ?? "").split(",")) {
    const id = part.trim();
    if (id === "") {
      continue;
    }
    if (!/^\d{15,22}$/.test(id)) {
      throw new Error(`Invalid ${name} entry. Expected Discord user ids separated by commas.`);
    }
    ids.add(id);
  }
  return ids;
}

export function parseSpeakerMap(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!raw || raw.trim() === "") {
    return map;
  }

  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (trimmed === "") {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      throw new Error('Invalid SPEAKER_MAP entry. Expected "userId=label".');
    }
    const userId = trimmed.slice(0, separatorIndex).trim();
    const label = trimmed.slice(separatorIndex + 1).trim();
    if (userId === "" || label === "") {
      throw new Error("Invalid SPEAKER_MAP entry. Both userId and label are required.");
    }
    map.set(userId, label);
  }

  return map;
}

function parseBoundedInt(
  name: string,
  raw: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (!raw || raw.trim() === "") {
    return defaultValue;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}. Expected an integer between ${min} and ${max}.`);
  }
  return value;
}

export function parseSearchUrl(raw: string | undefined): string {
  const value = raw?.trim() ?? "";
  if (value === "") {
    return DEFAULT_BROWSER_SEARCH_URL;
  }
  let url: URL | null = null;
  try {
    url = new URL(value.replace("{query}", "x"));
  } catch {
    // Reported below.
  }
  if (!url || url.protocol !== "https:" || !value.includes("{query}")) {
    throw new Error("Invalid BROWSER_SEARCH_URL. Expected an https URL that contains {query}.");
  }
  return value;
}

export function parseLanguageCodes(raw: string | undefined): string[] {
  if (!raw || raw.trim() === "") {
    return [...DEFAULT_GEMINI_LANGUAGE_CODES];
  }
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === "auto") {
    return [];
  }
  const codes = trimmed
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return codes.length > 0 ? codes : [...DEFAULT_GEMINI_LANGUAGE_CODES];
}

export function redactConfigValues(
  text: string,
  config:
    | Pick<
        AppConfig,
        | "discordToken"
        | "discordClientId"
        | "discordGuildId"
        | "discordVoiceChannelId"
        | "discordLogChannelId"
        | "geminiApiKey"
      >
    | undefined,
): string {
  if (!config) {
    return text;
  }
  const values = [
    config.discordToken,
    config.discordClientId,
    config.discordGuildId,
    config.discordVoiceChannelId ?? "",
    config.discordLogChannelId ?? "",
    config.geminiApiKey,
  ]
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length);
  let masked = text;
  for (const value of values) {
    masked = masked.replaceAll(value, "[REDACTED]");
  }
  return masked;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const requiredKeys = [
    "DISCORD_TOKEN",
    "DISCORD_CLIENT_ID",
    "DISCORD_GUILD_ID",
    "GEMINI_API_KEY",
  ] as const;
  const missing = requiredKeys.filter((key) => !env[key] || env[key]?.trim() === "");
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(", ")}`);
  }

  const voiceChannelId = env.DISCORD_VOICE_CHANNEL_ID?.trim();
  const logChannelId = env.DISCORD_LOG_CHANNEL_ID?.trim();
  const autoJoinRaw = env.AUTO_JOIN_VOICE?.trim().toLowerCase();
  const autoJoinVoice = autoJoinRaw !== "false" && autoJoinRaw !== "0";
  const model = env.GEMINI_MODEL?.trim();
  const replyModel = env.GEMINI_REPLY_MODEL?.trim();
  const ttsModel = env.GEMINI_TTS_MODEL?.trim();
  const ttsVoice = env.GEMINI_TTS_VOICE?.trim();
  const characterPromptPath = env.CHARACTER_PROMPT_PATH?.trim();
  const replyPromptPath = env.REPLY_PROMPT_PATH?.trim();

  return {
    discordToken: env.DISCORD_TOKEN!.trim(),
    discordClientId: env.DISCORD_CLIENT_ID!.trim(),
    discordGuildId: env.DISCORD_GUILD_ID!.trim(),
    discordVoiceChannelId: voiceChannelId && voiceChannelId.length > 0 ? voiceChannelId : undefined,
    discordLogChannelId: logChannelId && logChannelId.length > 0 ? logChannelId : undefined,
    discordChatChannelIds: (env.DISCORD_CHAT_CHANNEL_IDS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
    autoJoinVoice,
    geminiApiKey: env.GEMINI_API_KEY!.trim(),
    voiceMode: parseVoiceMode(env.VOICE_MODE),
    geminiLiveModel: env.GEMINI_LIVE_MODEL?.trim() || DEFAULT_GEMINI_LIVE_MODEL,
    geminiLiveProactiveAudio: ["true", "1"].includes(
      env.GEMINI_LIVE_PROACTIVE_AUDIO?.trim().toLowerCase() ?? "",
    ),
    geminiLiveThinkingBudget:
      (env.GEMINI_LIVE_THINKING_BUDGET ?? "").trim() === ""
        ? null
        : parseBoundedInt("GEMINI_LIVE_THINKING_BUDGET", env.GEMINI_LIVE_THINKING_BUDGET, 0, 0, 24_576),
    livePromptPath: env.LIVE_PROMPT_PATH?.trim() || DEFAULT_LIVE_PROMPT_PATH,
    geminiModel: model && model.length > 0 ? model : DEFAULT_GEMINI_MODEL,
    geminiReplyModel:
      replyModel && replyModel.length > 0 ? replyModel : DEFAULT_GEMINI_REPLY_MODEL,
    geminiTtsModel: ttsModel && ttsModel.length > 0 ? ttsModel : DEFAULT_GEMINI_TTS_MODEL,
    geminiTtsVoice: ttsVoice && ttsVoice.length > 0 ? ttsVoice : DEFAULT_GEMINI_TTS_VOICE,
    ttsVolumePercent: parseBoundedInt(
      "TTS_VOLUME_PERCENT",
      env.TTS_VOLUME_PERCENT,
      DEFAULT_TTS_VOLUME_PERCENT,
      0,
      200,
    ),
    ttsLeadInMs: parseBoundedInt("TTS_LEAD_IN_MS", env.TTS_LEAD_IN_MS, DEFAULT_TTS_LEAD_IN_MS, 0, 1_000),
    geminiLanguageCodes: parseLanguageCodes(env.GEMINI_LANGUAGE_CODES),
    replyDebounceMs: parseBoundedInt(
      "REPLY_DEBOUNCE_MS",
      env.REPLY_DEBOUNCE_MS,
      DEFAULT_REPLY_DEBOUNCE_MS,
      MIN_REPLY_DEBOUNCE_MS,
      MAX_REPLY_DEBOUNCE_MS,
    ),
    replyMaxWaitMs: parseBoundedInt(
      "REPLY_MAX_WAIT_MS",
      env.REPLY_MAX_WAIT_MS,
      DEFAULT_REPLY_MAX_WAIT_MS,
      MIN_REPLY_MAX_WAIT_MS,
      MAX_REPLY_MAX_WAIT_MS,
    ),
    voiceQuietGapMs: parseBoundedInt(
      "VOICE_QUIET_GAP_MS",
      env.VOICE_QUIET_GAP_MS,
      DEFAULT_VOICE_QUIET_GAP_MS,
      MIN_VOICE_QUIET_GAP_MS,
      MAX_VOICE_QUIET_GAP_MS,
    ),
    voiceHoldMaxMs: parseBoundedInt(
      "VOICE_HOLD_MAX_MS",
      env.VOICE_HOLD_MAX_MS,
      DEFAULT_VOICE_HOLD_MAX_MS,
      MIN_VOICE_HOLD_MAX_MS,
      MAX_VOICE_HOLD_MAX_MS,
    ),
    voiceBargeInMs: parseBoundedInt(
      "VOICE_BARGE_IN_MS",
      env.VOICE_BARGE_IN_MS,
      DEFAULT_VOICE_BARGE_IN_MS,
      MIN_VOICE_BARGE_IN_MS,
      MAX_VOICE_BARGE_IN_MS,
    ),
    characterPromptPath:
      characterPromptPath && characterPromptPath.length > 0
        ? characterPromptPath
        : DEFAULT_CHARACTER_PROMPT_PATH,
    replyPromptPath:
      replyPromptPath && replyPromptPath.length > 0 ? replyPromptPath : DEFAULT_REPLY_PROMPT_PATH,
    shareDir: env.SHARE_DIR?.trim() || DEFAULT_SHARE_DIR,
    browserExecutablePath: findBrowserExecutable(env.BROWSER_EXECUTABLE_PATH),
    browserSearchUrl: parseSearchUrl(env.BROWSER_SEARCH_URL),
    browseMaxSteps: parseBoundedInt(
      "BROWSE_MAX_STEPS",
      env.BROWSE_MAX_STEPS,
      DEFAULT_BROWSE_MAX_STEPS,
      1,
      15,
    ),
    browseMaxSeconds: parseBoundedInt(
      "BROWSE_MAX_SECONDS",
      env.BROWSE_MAX_SECONDS,
      DEFAULT_BROWSE_MAX_SECONDS,
      10,
      180,
    ),
    memoryDir: env.MEMORY_DIR?.trim() || DEFAULT_MEMORY_DIR,
    memoryMaxChars: parseBoundedInt(
      "MEMORY_MAX_CHARS",
      env.MEMORY_MAX_CHARS,
      DEFAULT_MEMORY_MAX_CHARS,
      0,
      20_000,
    ),
    memoryIdleSeconds: parseBoundedInt(
      "MEMORY_IDLE_SECONDS",
      env.MEMORY_IDLE_SECONDS,
      DEFAULT_MEMORY_IDLE_SECONDS,
      5,
      3_600,
    ),
    geminiMemoryModel: env.GEMINI_MEMORY_MODEL?.trim() || DEFAULT_GEMINI_MEMORY_MODEL,
    claudeStatusDir: env.CLAUDE_STATUS_DIR?.trim() || DEFAULT_CLAUDE_STATUS_DIR,
    claudeRequestDir: env.CLAUDE_REQUEST_DIR?.trim() || DEFAULT_CLAUDE_REQUEST_DIR,
    claudeRequestUserIds: parseUserIds("CLAUDE_REQUEST_USER_IDS", env.CLAUDE_REQUEST_USER_IDS),
    speakerMap: parseSpeakerMap(env.SPEAKER_MAP),
    silenceTimeoutMs: parseBoundedInt(
      "SILENCE_TIMEOUT_MS",
      env.SILENCE_TIMEOUT_MS,
      DEFAULT_SILENCE_TIMEOUT_MS,
      MIN_SILENCE_TIMEOUT_MS,
      MAX_SILENCE_TIMEOUT_MS,
    ),
    debugVoice: env.DEBUG_VOICE === "true" || env.DEBUG_VOICE === "1",
    debugWebPort: parseBoundedInt(
      "DEBUG_WEB_PORT",
      env.DEBUG_WEB_PORT,
      DEFAULT_DEBUG_WEB_PORT,
      0,
      65_535,
    ),
    avatarVrmPath: env.AVATAR_VRM_PATH?.trim() || DEFAULT_AVATAR_VRM_PATH,
  };
}
