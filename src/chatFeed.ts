/**
 * Recent posts of the Discord text chat, kept as reference material for replies.
 *
 * The reply prompt only carries a short index of the posts. The bytes of an attachment are
 * handed to the model when it asks for them, so replies that do not need the chat stay as
 * fast as before.
 */

import { formatJapanTime } from "./japanTime.js";

export const DEFAULT_CHAT_MAX_POSTS = 12;
export const DEFAULT_CHAT_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const MAX_INLINE_TEXT_CHARS = 400;
const MAX_ATTACHMENTS_PER_LOOK = 6;
const MAX_NOTE_CHARS = 240;
const MAX_BINARY_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 256 * 1024;
const MAX_TEXT_FILE_CHARS = 6000;
const DOWNLOAD_TIMEOUT_MS = 15_000;
const ALLOWED_ATTACHMENT_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/bmp",
]);
const IMAGE_EXTENSION_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  bmp: "image/bmp",
};
const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "log", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini",
  "xml", "html", "css", "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rs", "go", "c", "h", "cc",
  "cpp", "hpp", "java", "kt", "rb", "sh", "bash", "zsh", "s", "asm", "ld", "mk", "diff", "patch",
  "sql", "lua", "zig", "swift", "cs", "php", "pl", "tex", "srt", "vtt", "conf", "cfg", "env",
]);

export type ChatAttachmentKind = "image" | "pdf" | "text" | "other";

export interface ChatAttachmentInput {
  name: string;
  url: string;
  contentType?: string | null | undefined;
  size: number;
  width?: number | null | undefined;
  height?: number | null | undefined;
}

export interface ChatPostInput {
  id: string;
  /** The channel the post is in. Used to post a file where the conversation is. */
  channelId?: string;
  channelName: string;
  authorName: string;
  text: string;
  timestamp: Date;
  attachments: readonly ChatAttachmentInput[];
  /** True when Discord withheld the body (no Message Content intent and no mention of the bot). */
  hidden?: boolean;
}

export interface ChatAttachment extends ChatAttachmentInput {
  /** Short handle the model uses to ask for this attachment, such as `F3`. */
  ref: string;
  kind: ChatAttachmentKind;
  /** What the AI saw when it opened this attachment, so it does not have to open it again. */
  note?: string;
}

interface StoredPost extends Omit<ChatPostInput, "attachments"> {
  attachments: ChatAttachment[];
}

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mime_type: string }
  | { type: "document"; data: string; mime_type: string };

export type FetchAttachment = (
  url: string,
  options: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

export interface ChatFeedOptions {
  maxPosts?: number;
  maxAgeMs?: number;
  fetchAttachment?: FetchAttachment;
  now?: () => Date;
}

export interface ChatFeed {
  /** Adds a post, or replaces it when a post with the same id was edited. Returns the stored attachments. */
  upsertPost(post: ChatPostInput): ChatAttachment[];
  removePost(id: string): void;
  /** One line per recent post for the reply prompt, or null when there is nothing to show. */
  formatIndex(): string | null;
  /** The refs among the requested ones that exist. No refs means the newest post's attachments. */
  resolveRefs(refs: readonly string[]): string[];
  /** Stores a description of an attachment that was opened. Unknown refs are ignored. */
  setNote(ref: string, note: string): void;
  /** The refs among the given ones that exist and have no description yet. */
  refsWithoutNote(refs: readonly string[]): string[];
  /** Content blocks holding what the requested attachments contain. No refs means the newest post's attachments. */
  loadAttachments(refs: readonly string[], signal?: AbortSignal): Promise<ChatContentPart[]>;
  /** The bytes of one attachment, for posting it again. Rejects when it is gone or too large. */
  readAttachment(ref: string, signal?: AbortSignal): Promise<{ name: string; bytes: Buffer }>;
  /** The channel of the newest post, or null when no post with a known channel is kept. */
  latestChannelId(): string | null;
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

function baseMimeType(contentType: string | null | undefined): string {
  return (contentType ?? "").split(";")[0]!.trim().toLowerCase();
}

export function classifyAttachment(
  name: string,
  contentType: string | null | undefined,
): { kind: ChatAttachmentKind; mimeType: string } {
  const mime = baseMimeType(contentType);
  const extension = extensionOf(name);
  if (IMAGE_MIME_TYPES.has(mime)) {
    return { kind: "image", mimeType: mime };
  }
  if (mime === "application/pdf" || (mime === "" && extension === "pdf")) {
    return { kind: "pdf", mimeType: "application/pdf" };
  }
  if (mime.startsWith("text/") || mime === "application/json" || TEXT_EXTENSIONS.has(extension)) {
    return { kind: "text", mimeType: mime === "" ? "text/plain" : mime };
  }
  const imageMime = mime === "" ? IMAGE_EXTENSION_MIME[extension] : undefined;
  if (imageMime) {
    return { kind: "image", mimeType: imageMime };
  }
  return { kind: "other", mimeType: mime };
}

function isAllowedAttachmentUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && ALLOWED_ATTACHMENT_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

function describeAttachment(attachment: ChatAttachment): string {
  const kindLabel =
    attachment.kind === "image"
      ? attachment.width && attachment.height
        ? `画像 ${attachment.width}x${attachment.height}`
        : "画像"
      : attachment.kind === "pdf"
        ? "PDF"
        : attachment.kind === "text"
          ? "テキストファイル"
          : "開けない形式";
  const seen = attachment.note ? `〔見た内容: ${attachment.note}〕` : "";
  return `${attachment.ref} ${attachment.name}（${kindLabel}, ${formatSize(attachment.size)}）${seen}`;
}

function oneLine(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…（以下省略）` : flat;
}

/** Parses `F3`, `f3` or a bare `3` into the canonical ref. */
export function normalizeAttachmentRef(raw: string): string | null {
  const match = /^F?(\d{1,6})$/i.exec(raw.trim());
  return match ? `F${Number(match[1])}` : null;
}

export function createChatFeed(options: ChatFeedOptions = {}): ChatFeed {
  const maxPosts = options.maxPosts ?? DEFAULT_CHAT_MAX_POSTS;
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_CHAT_MAX_AGE_MS;
  const fetchAttachment: FetchAttachment =
    options.fetchAttachment ?? ((url, init) => fetch(url, { signal: init.signal }));
  const now = options.now ?? (() => new Date());

  let posts: StoredPost[] = [];
  let nextRef = 1;
  const downloads = new Map<string, Promise<Buffer>>();

  const prune = (): void => {
    const cutoff = now().getTime() - maxAgeMs;
    const kept = posts.filter((post) => post.timestamp.getTime() >= cutoff).slice(-maxPosts);
    if (kept.length === posts.length) {
      return;
    }
    const keptRefs = new Set(kept.flatMap((post) => post.attachments.map((entry) => entry.ref)));
    for (const ref of downloads.keys()) {
      if (!keptRefs.has(ref)) {
        downloads.delete(ref);
      }
    }
    posts = kept;
  };

  const download = (attachment: ChatAttachment, signal?: AbortSignal): Promise<Buffer> => {
    const cached = downloads.get(attachment.ref);
    if (cached) {
      return cached;
    }
    const limit = attachment.kind === "text" ? MAX_TEXT_FILE_BYTES : MAX_BINARY_BYTES;
    const promise = (async (): Promise<Buffer> => {
      if (!isAllowedAttachmentUrl(attachment.url)) {
        throw new Error("attachment is not hosted on Discord");
      }
      if (attachment.size > limit) {
        throw new Error("attachment is too large");
      }
      const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
      const response = await fetchAttachment(attachment.url, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        throw new Error(`download failed with HTTP ${response.status}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > limit) {
        throw new Error("attachment is too large");
      }
      return bytes;
    })();
    downloads.set(attachment.ref, promise);
    promise.catch(() => {
      // A failed download is retried the next time the attachment is asked for.
      if (downloads.get(attachment.ref) === promise) {
        downloads.delete(attachment.ref);
      }
    });
    return promise;
  };

  const findAttachment = (ref: string): { post: StoredPost; attachment: ChatAttachment } | null => {
    for (const post of posts) {
      const attachment = post.attachments.find((entry) => entry.ref === ref);
      if (attachment) {
        return { post, attachment };
      }
    }
    return null;
  };

  return {
    upsertPost(post: ChatPostInput): ChatAttachment[] {
      const existing = posts.find((entry) => entry.id === post.id);
      const attachments = post.attachments.map((input): ChatAttachment => {
        const known = existing?.attachments.find((entry) => entry.url === input.url);
        if (known) {
          return known;
        }
        return {
          ...input,
          ref: `F${nextRef++}`,
          kind: classifyAttachment(input.name, input.contentType).kind,
        };
      });
      const stored: StoredPost = { ...post, attachments };
      posts = posts.filter((entry) => entry.id !== post.id);
      let insertIndex = posts.length;
      while (
        insertIndex > 0 &&
        posts[insertIndex - 1]!.timestamp.getTime() > stored.timestamp.getTime()
      ) {
        insertIndex -= 1;
      }
      posts.splice(insertIndex, 0, stored);
      prune();
      // Images are fetched as soon as they are posted so that looking at them later only costs the model call.
      for (const attachment of attachments) {
        if (attachment.kind === "image" && findAttachment(attachment.ref)) {
          download(attachment).catch(() => {});
        }
      }
      return attachments;
    },

    removePost(id: string): void {
      const before = posts.length;
      posts = posts.filter((entry) => entry.id !== id);
      if (posts.length !== before) {
        const keptRefs = new Set(posts.flatMap((post) => post.attachments.map((entry) => entry.ref)));
        for (const ref of downloads.keys()) {
          if (!keptRefs.has(ref)) {
            downloads.delete(ref);
          }
        }
      }
    },

    formatIndex(): string | null {
      prune();
      if (posts.length === 0) {
        return null;
      }
      return posts
        .map((post) => {
          const time = `${formatJapanTime(post.timestamp)}] #${post.channelName}`;
          if (post.hidden) {
            return `[${time} ${post.authorName}:（中身が見えない投稿。あなたへのメンションを付けて貼り直してもらうと見える）`;
          }
          const text = post.text.trim() === "" ? "" : ` ${oneLine(post.text, MAX_INLINE_TEXT_CHARS)}`;
          const files =
            post.attachments.length === 0
              ? ""
              : ` ［添付: ${post.attachments.map(describeAttachment).join(" / ")}］`;
          return `[${time} ${post.authorName}:${text}${files}`;
        })
        .join("\n");
    },

    resolveRefs(refs: readonly string[]): string[] {
      prune();
      if (refs.length === 0) {
        const newest = [...posts].reverse().find((post) => post.attachments.length > 0);
        return (newest?.attachments ?? []).slice(0, MAX_ATTACHMENTS_PER_LOOK).map((entry) => entry.ref);
      }
      return [...new Set(refs)].filter((ref) => findAttachment(ref) !== null);
    },

    setNote(ref: string, note: string): void {
      const found = findAttachment(ref);
      const flat = note.replace(/\s+/g, " ").trim();
      if (found && flat !== "") {
        found.attachment.note = flat.length > MAX_NOTE_CHARS ? `${flat.slice(0, MAX_NOTE_CHARS)}…` : flat;
      }
    },

    refsWithoutNote(refs: readonly string[]): string[] {
      return refs.filter((ref) => {
        const found = findAttachment(ref);
        return found !== null && found.attachment.note === undefined;
      });
    },

    async loadAttachments(
      refs: readonly string[],
      signal?: AbortSignal,
    ): Promise<ChatContentPart[]> {
      prune();
      let targets = [...new Set(refs)]
        .map((ref) => ({ ref, found: findAttachment(ref) }))
        .slice(0, MAX_ATTACHMENTS_PER_LOOK);
      if (targets.length === 0) {
        const newest = [...posts].reverse().find((post) => post.attachments.length > 0);
        targets = (newest?.attachments ?? [])
          .slice(0, MAX_ATTACHMENTS_PER_LOOK)
          .map((attachment) => ({ ref: attachment.ref, found: { post: newest!, attachment } }));
      }

      const loaded = await Promise.all(
        targets.map(async ({ ref, found }): Promise<ChatContentPart[]> => {
          if (!found) {
            return [{ type: "text", text: `${ref}: この番号の添付は見つからない。` }];
          }
          const { post, attachment } = found;
          const heading = `${ref} ${attachment.name}（${post.authorName} が投稿）`;
          if (attachment.kind === "other") {
            return [{ type: "text", text: `${heading}: この形式のファイルは開けない。` }];
          }
          try {
            const bytes = await download(attachment, signal);
            if (attachment.kind === "text") {
              const text = bytes.toString("utf8");
              const body =
                text.length > MAX_TEXT_FILE_CHARS
                  ? `${text.slice(0, MAX_TEXT_FILE_CHARS)}\n…（以下省略）`
                  : text;
              return [{ type: "text", text: `${heading} の中身:\n<<<\n${body}\n>>>` }];
            }
            const mimeType = classifyAttachment(attachment.name, attachment.contentType).mimeType;
            return [
              { type: "text", text: `${heading}:` },
              attachment.kind === "image"
                ? { type: "image", data: bytes.toString("base64"), mime_type: mimeType }
                : { type: "document", data: bytes.toString("base64"), mime_type: mimeType },
            ];
          } catch (error: unknown) {
            if (signal?.aborted) {
              throw error;
            }
            const reason = error instanceof Error ? error.message : String(error);
            return [{ type: "text", text: `${heading}: 読み込めなかった（${reason}）。` }];
          }
        }),
      );
      return loaded.flat();
    },

    async readAttachment(
      ref: string,
      signal?: AbortSignal,
    ): Promise<{ name: string; bytes: Buffer }> {
      prune();
      const found = findAttachment(ref);
      if (!found) {
        throw new Error(`no attachment ${ref} in the recent posts`);
      }
      return { name: found.attachment.name, bytes: await download(found.attachment, signal) };
    },

    latestChannelId(): string | null {
      prune();
      return [...posts].reverse().find((post) => post.channelId)?.channelId ?? null;
    },
  };
}
