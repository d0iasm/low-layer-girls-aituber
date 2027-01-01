import { GoogleGenAI, Modality, type LiveConnectConfig } from "@google/genai";

export const DEFAULT_GEMINI_LIVE_MODEL = "gemini-3.8-live";
export const LIVE_INPUT_SAMPLE_RATE = 16_000;
export const DEFAULT_LIVE_OUTPUT_SAMPLE_RATE = 24_000;
const LIVE_INPUT_MIME_TYPE = `audio/pcm;rate=${LIVE_INPUT_SAMPLE_RATE}`;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
// A connection that lasted this long was a working one, so the next retry starts quickly again.
const STABLE_CONNECTION_MS = 30_000;

/** The part of the SDK's session this module uses. */
export interface LiveConnection {
  sendRealtimeInput(params: {
    audio?: { data: string; mimeType: string };
    audioStreamEnd?: boolean;
  }): void;
  close(): void;
}

/** The part of a server message this module reads. */
export interface LiveMessage {
  setupComplete?: unknown;
  serverContent?: {
    modelTurn?: {
      parts?: Array<{
        inlineData?: { data?: string; mimeType?: string };
        thought?: boolean;
      }>;
    };
    turnComplete?: boolean;
    interrupted?: boolean;
    generationComplete?: boolean;
    inputTranscription?: { text?: string; finished?: boolean };
    outputTranscription?: { text?: string; finished?: boolean };
  };
  goAway?: { timeLeft?: string };
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
  usageMetadata?: { totalTokenCount?: number };
}

export interface LiveConnectCallbacks {
  onmessage: (message: LiveMessage) => void;
  onerror: (event: { message?: string }) => void;
  onclose: (event: { code?: number; reason?: string }) => void;
}

export type ConnectLive = (params: {
  model: string;
  config: LiveConnectConfig;
  callbacks: LiveConnectCallbacks;
}) => Promise<LiveConnection>;

export interface LiveSessionOptions {
  apiKey: string;
  model: string;
  voice: string;
  /**
   * Lets the model stay silent when it is not spoken to. Only some models take it (the
   * 2.5 native audio ones, on the v1alpha API), so it is off unless asked for.
   */
  proactiveAudio?: boolean;
  /**
   * Tokens the model may think with before it answers; 0 asks for none. Null leaves the model's
   * own default, which is also the only choice for models that refuse the setting.
   */
  thinkingBudget?: number | null;
  /** Asked for at every connection, so a reconnection carries the current time and memory. */
  buildSystemInstruction: () => string;
  /** Audio of the model's turn: PCM16 mono at `sampleRate`. */
  onAudio: (pcm: Buffer, sampleRate: number) => void;
  /** A piece of what the people said, as the model heard it. */
  onInputTranscript: (text: string, finished: boolean) => void;
  /** A piece of what the model is saying. */
  onOutputTranscript: (text: string, finished: boolean) => void;
  /** The people started to talk while the model was generating: what was not played is void. */
  onInterrupted: () => void;
  /** All audio of the turn has been sent. */
  onGenerationComplete: () => void;
  onTurnComplete: () => void;
  /** One-line reports for the log. They never contain what was said. */
  onStatus: (message: string) => void;
  onError: (error: unknown) => void;
  connect?: ConnectLive;
  setTimeout?: (callback: () => void, ms: number) => unknown;
  clearTimeout?: (timer: unknown) => void;
  now?: () => number;
}

export interface LiveSession {
  /** 16kHz mono PCM16. Dropped while the connection is down. */
  sendAudio(pcm16kMono: Buffer): void;
  /** The talk has paused: the far end works through what it still holds. */
  endAudioStream(): void;
  isConnected(): boolean;
  stop(): void;
}

export function buildLiveConnectConfig(
  options: Pick<LiveSessionOptions, "voice" | "proactiveAudio" | "thinkingBudget">,
  systemInstruction: string,
  resumptionHandle: string | null,
): LiveConnectConfig {
  return {
    responseModalities: [Modality.AUDIO],
    systemInstruction,
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voice } } },
    // The text of both sides, for the log and the long-term memory.
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    // A connection lasts about ten minutes; the handle carries the talk over to the next one.
    sessionResumption: resumptionHandle === null ? {} : { handle: resumptionHandle },
    // Without it a session ends when its context is full (about a quarter of an hour of audio).
    contextWindowCompression: { slidingWindow: {} },
    ...(options.proactiveAudio ? { proactivity: { proactiveAudio: true } } : {}),
    ...(options.thinkingBudget === null || options.thinkingBudget === undefined
      ? {}
      : { thinkingConfig: { thinkingBudget: options.thinkingBudget } }),
  };
}

function parseSampleRate(mimeType: string | undefined): number {
  const match = /rate=(\d+)/.exec(mimeType ?? "");
  const rate = match ? Number(match[1]) : Number.NaN;
  return Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_LIVE_OUTPUT_SAMPLE_RATE;
}

function createSdkConnector(apiKey: string, proactiveAudio: boolean): ConnectLive {
  const ai = new GoogleGenAI({
    apiKey,
    // Proactive audio is offered on the alpha version of the API only.
    httpOptions: { apiVersion: proactiveAudio ? "v1alpha" : "v1beta" },
  });
  return (params) =>
    ai.live.connect({
      model: params.model,
      config: params.config,
      callbacks: {
        onmessage: (message) => params.callbacks.onmessage(message as LiveMessage),
        onerror: (event) => params.callbacks.onerror(event as { message?: string }),
        onclose: (event) => params.callbacks.onclose(event as { code?: number; reason?: string }),
      },
    });
}

/**
 * One conversation with the Live API that outlives its connections: it reconnects when the
 * server closes one, and resumes the same talk with the handle the server gave.
 */
export function createLiveSession(options: LiveSessionOptions): LiveSession {
  const connect = options.connect ?? createSdkConnector(options.apiKey, options.proactiveAudio === true);
  const startTimer = options.setTimeout ?? ((callback, ms) => setTimeout(callback, ms));
  const stopTimer =
    options.clearTimeout ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const now = options.now ?? (() => Date.now());

  let connection: LiveConnection | null = null;
  // Counts the connections, so what a closed one still reports is ignored.
  let generation = 0;
  let resumptionHandle: string | null = null;
  let retryMs = RECONNECT_MIN_MS;
  let retryTimer: unknown = null;
  let turnOpen = false;
  let leaveWhenIdle = false;
  let stopped = false;

  const scheduleReconnect = (): void => {
    if (stopped || retryTimer !== null) {
      return;
    }
    const waitMs = retryMs;
    retryMs = Math.min(RECONNECT_MAX_MS, retryMs * 2);
    retryTimer = startTimer(() => {
      retryTimer = null;
      void open();
    }, waitMs);
  };

  const dropConnection = (): void => {
    const current = connection;
    connection = null;
    generation += 1;
    if (turnOpen) {
      // The rest of the turn will never arrive; what did arrive is still played.
      turnOpen = false;
      options.onTurnComplete();
    }
    try {
      current?.close();
    } catch {
      // Already closed.
    }
  };

  /** Moves to a fresh connection before the server cuts the old one. */
  const renew = (): void => {
    leaveWhenIdle = false;
    dropConnection();
    retryMs = RECONNECT_MIN_MS;
    void open();
  };

  const handleMessage = (message: LiveMessage): void => {
    if (message.sessionResumptionUpdate) {
      const update = message.sessionResumptionUpdate;
      if (update.resumable !== false && update.newHandle) {
        resumptionHandle = update.newHandle;
      }
    }
    if (message.goAway) {
      options.onStatus(`the server will close this connection (${message.goAway.timeLeft ?? "soon"})`);
      if (turnOpen) {
        leaveWhenIdle = true;
      } else {
        renew();
        return;
      }
    }
    const content = message.serverContent;
    if (!content) {
      return;
    }
    if (content.inputTranscription?.text) {
      options.onInputTranscript(
        content.inputTranscription.text,
        content.inputTranscription.finished === true,
      );
    }
    for (const part of content.modelTurn?.parts ?? []) {
      const data = part.inlineData?.data;
      if (!data || part.thought) {
        continue;
      }
      turnOpen = true;
      options.onAudio(Buffer.from(data, "base64"), parseSampleRate(part.inlineData?.mimeType));
    }
    if (content.outputTranscription?.text) {
      options.onOutputTranscript(
        content.outputTranscription.text,
        content.outputTranscription.finished === true,
      );
    }
    if (content.interrupted) {
      options.onInterrupted();
    }
    if (content.generationComplete) {
      options.onGenerationComplete();
    }
    if (content.turnComplete) {
      turnOpen = false;
      options.onTurnComplete();
      if (leaveWhenIdle) {
        renew();
      }
    }
  };

  const open = async (): Promise<void> => {
    if (stopped || connection !== null) {
      return;
    }
    generation += 1;
    const mine = generation;
    const resumed = resumptionHandle !== null;
    const openedAt = now();
    let lost = false;
    const handleLoss = (reason: string): void => {
      if (lost || stopped || mine !== generation) {
        return;
      }
      lost = true;
      options.onStatus(`disconnected (${reason})`);
      if (now() - openedAt >= STABLE_CONNECTION_MS) {
        retryMs = RECONNECT_MIN_MS;
      } else if (resumed) {
        // A handle the server no longer takes must not be tried for ever.
        resumptionHandle = null;
      }
      dropConnection();
      scheduleReconnect();
    };
    try {
      const opened = await connect({
        model: options.model,
        config: buildLiveConnectConfig(options, options.buildSystemInstruction(), resumptionHandle),
        callbacks: {
          onmessage: (message) => {
            if (mine !== generation || stopped) {
              return;
            }
            try {
              handleMessage(message);
            } catch (error: unknown) {
              options.onError(error);
            }
          },
          onerror: (event) => {
            if (mine === generation && !stopped) {
              options.onError(new Error(`Live API error: ${event.message ?? "unknown error"}`));
            }
          },
          onclose: (event) => {
            handleLoss(`code=${event.code ?? "?"}${event.reason ? ` ${event.reason}` : ""}`);
          },
        },
      });
      if (stopped || mine !== generation || lost) {
        try {
          opened.close();
        } catch {
          // Already closed.
        }
        return;
      }
      connection = opened;
      options.onStatus(resumed ? "connected (resumed the talk)" : "connected");
    } catch (error: unknown) {
      if (stopped || mine !== generation) {
        return;
      }
      if (resumed) {
        resumptionHandle = null;
      }
      options.onError(error);
      scheduleReconnect();
    }
  };

  void open();

  const send = (params: Parameters<LiveConnection["sendRealtimeInput"]>[0]): void => {
    if (!connection) {
      return;
    }
    try {
      connection.sendRealtimeInput(params);
    } catch (error: unknown) {
      // The close that follows a broken socket starts the reconnection.
      options.onError(error);
    }
  };

  return {
    sendAudio(pcm16kMono: Buffer): void {
      if (pcm16kMono.length > 0) {
        send({ audio: { data: pcm16kMono.toString("base64"), mimeType: LIVE_INPUT_MIME_TYPE } });
      }
    },
    endAudioStream(): void {
      send({ audioStreamEnd: true });
    },
    isConnected(): boolean {
      return connection !== null;
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      if (retryTimer !== null) {
        stopTimer(retryTimer);
        retryTimer = null;
      }
      const current = connection;
      connection = null;
      generation += 1;
      try {
        current?.close();
      } catch {
        // Already closed.
      }
    },
  };
}
