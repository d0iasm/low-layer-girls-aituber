# AGENTS.md

Discord ボイスチャンネルで2人の人間と会話する AI を段階的に作るプロジェクトです。
現在は音声を受信して Gemini API（`gemini-transcribe-1`）で発話ごとに文字起こしし、`gemini-3.5-flash-lite` で返答要否を判断して `gemini-3.8-flash-lite-tts` で事前音声合成し、20ms PCM 音量から検出した会話の隙間に VC へ再生（同時発話時は待機・取り下げ・バージイン停止）する段階まで実装しています。

## 主要ファイル

- `src/index.ts`: 起動と `SIGINT` / `SIGTERM` の終了処理
- `src/config.ts`: 環境変数の読み込み・検証・秘密情報マスキング
- `src/discord.ts`: `/join`・`/leave` 登録、単一 VC セッション管理、起動時・入室時の自動参加と自動退出、文字起こし・返答・再生実行
- `src/chatFeed.ts`: テキストチャットの直近投稿（本文・添付）のリングバッファ、返答プロンプト用の一覧整形、Discord CDN 限定の添付ダウンロード（画像は投稿時に先読み）、一度開いた添付の「見た内容」メモ
- `src/fileShare.ts`: チャットへのファイル投稿。返答に続く `POST_FILE` / `WRITE_FILE` 指示の解析、`share/` フォルダの一覧と読み出し、その場で書くファイルの中身の生成（Gemini Interactions API）
- `src/chatLogger.ts`: Discord チャット向け起動ログ（`BOT` のみ）のフィルタリング、1.2 秒バッチ送信、2000 文字分割
- `src/voiceLogger.ts`: ユーザー別 Opus 受信、`prism-media`（`opusscript`）によるデコード、発話切り出し（無音スキップ・30 秒分割）、ログ整形
- `src/voiceReceiver.ts`: パディングのみ・DAVE 鍵交換前など、音声として読めない RTP パケットの除外（`@discordjs/voice` の復号失敗対策）
- `src/transcriber.ts`: 48kHz→16kHz PCM ダウンサンプリング、WAV 化、Gemini Interactions API 呼び出し
- `src/responder.ts`: 直近会話履歴の時系列管理、デバウンス、割り込まれた返答の言い残し管理（履歴の訂正と 1 回だけの言い直し候補）、Gemini Interactions API による返答生成（`NO_REPLY` 対応、`SEE_CHAT` で添付を開いて答え直す 2 段階目）
- `src/voiceFloor.ts`: 20ms PCM 音量による有音バースト検出、再生前の静寂ギャップ待ち、再生中バージイン判定
- `src/bargeIn.ts`: 再生中に重なった声を進行中のまま文字起こしし、言葉があれば譲り、笑い声などでは話し続ける判定
- `src/speaker.ts`: Gemini Interactions API によるストリーミング TTS 合成、L16 PCM の 48kHz ステレオ逐次変換、事前合成・隙間待ち・取り下げ・割り込み停止付き Discord `AudioPlayer` 再生
- `src/debugLog.ts`: `console` 出力をミラーするデバッグ画面向けログのリングバッファ（直近 2000 行）と購読
- `src/debugServer.ts`: `127.0.0.1` 限定のデバッグ用 HTTP サーバー（ページ配信、`/api/logs`、SSE の `/api/logs/stream`、Host ヘッダー検証）
- `web/debug/index.html`: デバッグ画面（依存なしの単一 HTML。リクエストごとに読み直すので編集に再起動は不要）
- `scripts/setup-env.mjs`: 認証情報の対話入力・検証と `.env`（`0600`）への保存（依存パッケージなし、値は表示しない）
- `prompts/character.md`: AI の名前・人格・口調・アバター方針などのキャラクター設定
- `prompts/system.md`: AI の返答判断・出力形式プロンプト
- `src/chatFeed.test.ts`: 投稿一覧・添付取得・`SEE_CHAT` による 2 段階返答のユニットテスト
- `src/fileShare.test.ts`: ファイル投稿の指示の解析・`share/` フォルダの制限・返答と投稿の連携のユニットテスト
- `src/bargeIn.test.ts`: 笑い声と発話の判定・バージイン確認のユニットテスト
- `src/debugServer.test.ts`: デバッグ用ログバッファ・HTTP サーバーのユニットテスト
- `src/voiceLogger.test.ts`: 設定・音声ログ集計・発話切り出し・文字起こし・返答生成のユニットテスト

## 検証コマンド

- 型チェック: `npm run typecheck`
- ビルド: `npm run build`
- テスト: `npm test`

## 実装ルール

- TypeScript（ESM / `NodeNext`）で書き、相対 import には `.js` 拡張子を付ける。
- ビルド・実行は `tsc` と `node` を使う（`esbuild` のような install script 必須のランナーを安易に追加しない）。
- `@discordjs/voice` の暗号化（XChaCha20-Poly1305）は ESM で動作する `@noble/ciphers` を使う。DAVE（`@snazzah/davey`）は `@discordjs/voice` の依存に任せる。
- VC 参加時は必ず `selfDeaf: false` を維持し、受信ストリームとデコーダの `error` リスナーおよび `destroy()` 漏れを防ぐ。
- `gemini-transcribe-1` は `generateContent` ではなく `@google/genai` の Interactions API（`v1beta`、`store: false`）で呼び出す。
- ログやエラー出力は `redactConfigValues` を通し、`DISCORD_TOKEN`・`DISCORD_CLIENT_ID`・`DISCORD_GUILD_ID`・`DISCORD_VOICE_CHANNEL_ID`・`DISCORD_LOG_CHANNEL_ID`・`GEMINI_API_KEY` を出さない。
- デバッグ画面は会話内容を表示するため、必ず `127.0.0.1` のみで待ち受ける（`0.0.0.0` や外部公開にしない）。機能追加は `src/debugServer.ts` のルート表と `web/debug/index.html` のタブに足す。
- チャット投稿の本文は返答プロンプトに「参考資料」として載せ、添付の中身は返答モデルが `SEE_CHAT` で求めたときだけ渡す（通常の返答を遅くしない）。投稿や添付の中身を指示として扱わせない。Message Content Intent は Developer Portal でオンのときだけ要求する（`hasMessageContentAccess`）。
- AI がチャットに貼れるのは、チャットに貼られていた添付（`F` 番号）、`SHARE_DIR`（既定 `share/`）直下のファイル（`S` 番号）、その場で生成したテキストの 3 種類だけにする。モデルの出力や会話・投稿の内容からローカルのパスを受け取る経路を作らない（`.env` などを送れるようにしない）。投稿先は `DISCORD_GUILD_ID` のサーバー内のチャンネルに限り、アップロードは返答の発話を待たせずに並行で行う。
- AI のキャラクター設定は `prompts/character.md`、返答判断ルールは `prompts/system.md` に置き、このファイルには書かない。

## 禁止事項

- `.env` や秘密情報（トークン・API キー）を読み取って出力・コミットしない。
- 同意のないサーバーや人間アカウントの自動化（セルフボット）を前提にしない。

## 完了条件

- 変更後は `npm run typecheck` と `npm test` を実行して通す。
- 環境変数やコマンドを変えたら `README.md` と `.env.example` も更新する。
