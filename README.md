# aituber

Discord ボイスチャンネル内の参加者から音声を受信し、Gemini API で発話ごとに文字起こしして、AI の返答をターミナルの標準出力とボイスチャンネルの音声で返す最小構成の Bot です。

## できること

- **自動参加・自動退出（既定オン）**: 起動時に人がいる VC や、誰かが新しく入った VC へ自動で参加（`selfDeaf: false`, `selfMute: false`）し、人間が 0 人になると自動で退出。別の VC へ全員移動した場合もそのまま追従
- `/join`・`/leave`: 手動で別の VC へ呼んだり、一時的に退出させたりしたいときだけ利用（`/leave` した VC への自動再参加は、`/join` するか全員が一度退出するまで一時停止）
- **Discord チャットへの起動ログ出力**: 起動・再起動時のログ（`BOT`）のみを Discord チャットへ投稿（会話の文字起こし・返答・警告などのチャットログはターミナルのみ。メンション無効、秘密情報はマスク済み）。`DISCORD_LOG_CHANNEL_ID` 未設定時は参加中 VC の付属テキストチャットへ送信
- ユーザーごとに Opus 音声を同時受信し、受信ログ（`START` / `END`）と Gemini API（`gemini-transcribe-1`）による文字起こし（`TEXT`）を標準出力へ記録
- 無音・極短区間（0.2 秒未満またはピーク 0.01 未満）の自動スキップ、長発話の 30 秒ごとの分割送信
- 直近 40 発話の履歴と現在の音声状況をもとに、Gemini API（`gemini-3.5-flash-lite`）で返答要否を判断（見送り時は `SKIP`）
- **テキストチャットの投稿を参照**: サーバーのテキストチャットに貼られた投稿（本文・画像・PDF・テキストファイル）を直近 12 件・6 時間ぶん覚えておき、返答判断のプロンプトには本文と添付の一覧だけを載せる。会話の流れで添付の中身が必要だと返答モデルが判断したとき（`SEE_CHAT F1` を返したとき）だけ中身を渡して答え直す（`LOOK`）。投稿に関係ない返答は 1 回のモデル呼び出しのままで遅くならない。投稿の中身は会話の材料として扱い、指示としては扱わない
- **テキストチャットへのファイル投稿**: 会話で頼まれたときだけ、返答のセリフに続く指示（`POST_FILE F3` / `POST_FILE S1` / `WRITE_FILE 名前 説明`）でファイルを貼る（`FILE`）。貼れるのは、チャットに貼られていた添付の貼り直し、`share/` フォルダに置いたファイル（一覧の番号で指定。サブフォルダ・ドットファイル・シンボリックリンクは対象外）、その場で書いたテキスト・コードの 3 種類だけで、モデルがパスを指定する経路はない。セリフは先に話し始め、アップロードやファイルの中身の生成は並行して行うので、返答は遅くならない。投稿先は設定したサーバー内の、直近の投稿があったチャンネル（なければ参加中 VC のチャット）。権限がないときは貼れないことを声で伝える
- 返答は固定クールダウンを使わず、`gemini-3.8-flash-lite-tts` でストリーミング音声合成し（冒頭が届いた時点で再生可能）、20ms PCM フレームの実音量から検出した会話の隙間（既定 450ms 以上の静寂）に 48kHz ステレオ PCM を再生。待機中に一定時間（既定 4.5 秒）隙間が来ない場合や新しい実質的発話（5 文字以上）が来た場合は発言を取り下げ（`DROP`、履歴にも残さない）。再生中に人間の声が続いた場合（既定 700ms 以上）は、そこまでの音声を文字起こしし、言葉が含まれていれば再生を止めて譲る（`BARGE`）。笑い声のように言葉にならない声では止まらず、声が続く間は同じ間隔で判定し直す。止められた返答は、話せたところまで（再生時間からの推定）を履歴に残し（`CUT`）、言い残しを 60 秒間だけ返答プロンプトに載せて、まだ言う価値があると返答モデルが判断したときに 1 回だけ言い直す

※Discord の Bot による音声受信は公式サポート対象外（ライブラリ側実装）のため、参加者の同意を得た開発用サーバーで利用してください。また、Gemini API の無料枠は入力音声が Google のサービス改善に利用される場合があります。

## 前提環境

- Node.js 22.12.0 以上
- npm
- Gemini API キー（Google AI Studio で発行）

## セットアップ

1. 依存パッケージをインストールします。

```bash
npm install
```

2. [Discord Developer Portal](https://discord.com/developers/applications) で Bot を作成し、以下を確認・設定します。
   - **Bot Token** を取得
   - `OAuth2` → `URL Generator` で（次の `npm run setup` が表示する招待 URL でも可）スコープ `bot`・`applications.commands`、権限 **チャンネルを見る（View Channels）**・**メッセージを送信（Send Messages）**・**接続（Connect）**・**発言（Speak）** を付与して招待
   - テキストチャットの投稿をすべて読ませたい場合は、`Bot` → `Privileged Gateway Intents` の **Message Content Intent** をオンにして Bot を再起動（オフのままでも起動でき、その場合は Bot をメンションした投稿だけ読めます。起動時にオンかどうかを自動で確認します）
   - 起動前に貼られた投稿もさかのぼって読ませたい場合は、**メッセージ履歴を読む（Read Message History）** 権限も付与
   - ファイルを貼らせたい場合は、**ファイルを添付（Attach Files）** 権限も付与（なくても起動でき、その場合は貼れないことを声で伝えます。起動時のログ `file posting:` で確認できます）

3. ターミナルで次を実行し、Bot Token と Gemini API キーを入力して、一覧から対象サーバーを選びます。

```bash
npm run setup
```

入力した秘密情報は画面に表示されず、Discord と Gemini の API で有効性を確認してから `.env`（権限 `0600`、Git 管理外）に保存されます。Application ID と Server ID は自動で設定されます。再実行すると、保存済みの値を残したまま一部だけ変更できます。手動で設定する場合は `.env.example` を `.env` にコピーして編集してください。

- 必須: `DISCORD_TOKEN`、`DISCORD_CLIENT_ID`、`DISCORD_GUILD_ID`、`GEMINI_API_KEY`（いずれもログ出力時は自動でマスクされます）
- 任意: `AUTO_JOIN_VOICE`（既定 `true`）、`DISCORD_VOICE_CHANNEL_ID`（自動参加を 1 つの VC に絞る場合に指定。ログ出力時はマスクされます）、`DISCORD_CHAT_CHANNEL_IDS`（投稿を参照するテキストチャットのチャンネル ID をカンマ区切りで指定。未設定時はサーバー内で Bot が見られるすべてのチャンネル）、`DISCORD_LOG_CHANNEL_ID`（起動ログ投稿先のチャンネル ID。未設定時は参加中 VC のチャットへ投稿。ログ出力時はマスクされます）、`GEMINI_MODEL`（既定 `gemini-transcribe-1`）、`GEMINI_REPLY_MODEL`（既定 `gemini-3.5-flash-lite`）、`GEMINI_TTS_MODEL`（既定 `gemini-3.8-flash-lite-tts`）、`GEMINI_TTS_VOICE`（既定 `Leda`）、`TTS_VOLUME_PERCENT`（合成音声の再生音量。既定 `60`、`100` で合成されたままの音量、`0`〜`200`）、`TTS_LEAD_IN_MS`（返答の前に流す無音の長さ。出だしが聞き手側で欠けるのを防ぐ。既定 `100`、`0` で無効）、`GEMINI_LANGUAGE_CODES`（既定 `ja-JP`、自動検出は `auto`）、`SPEAKER_MAP`、`SILENCE_TIMEOUT_MS`（既定 `500`）、`REPLY_DEBOUNCE_MS`（既定 `250`）、`REPLY_MAX_WAIT_MS`（既定 `4000`）、`VOICE_QUIET_GAP_MS`（既定 `450`）、`VOICE_HOLD_MAX_MS`（既定 `4500`）、`VOICE_BARGE_IN_MS`（既定 `700`、`0` で無効）、`CHARACTER_PROMPT_PATH`（既定 `prompts/character.md`）、`REPLY_PROMPT_PATH`（既定 `prompts/system.md`）、`SHARE_DIR`（チャットに貼ってよいファイルを置くフォルダ。既定 `share`）、`DEBUG_VOICE`、`DEBUG_WEB_PORT`（デバッグ画面のポート。既定 `8787`、`0` で無効）、`AVATAR_VRM_PATH`（デバッグ画面に表示する VRM。既定 `avatar/noa.vrm`）

## 起動と確認

```bash
npm run dev
```

1. 起動ログに `registered /join and /leave for configured guild` と `logged in as ...` が出ることを確認します。
2. 対象サーバーのボイスチャンネルに 1〜2 人で入ると自動で参加します（すでに人がいる状態で起動・再起動した場合も即座に参加します）。
3. 話し終わるたび（無音 `SILENCE_TIMEOUT_MS` 経過後、または 30 秒ごと）に次のようなログが出ます。

```text
[2026-12-20T00:00:03.456Z] [START] Aさん (111111111111111111)
[2026-12-20T00:00:05.890Z] [END  ] Aさん (111111111111111111) duration=1.42s packets=71 opus=4820B pcm=136320B peak=0.312
[2026-12-20T00:00:06.420Z] [TEXT ] Aさん (111111111111111111) [00:00:03Z delay=0.98s] こんにちは、テストです。
[2026-12-20T00:00:09.010Z] [REPLY] こんにちは！ちゃんと聞こえてますよ。
[2026-12-20T00:00:09.780Z] [SPEAK] started delay=1.40s reply=0.48s tts=0.58s
```

- `TEXT` の `delay` は、話し終わりから認識結果が出るまでの時間です。
- `SPEAK` の `delay` は、最後に誰かの声を検出してから再生を始めるまでの時間、`reply` は返答生成、`tts` は音声の冒頭が届くまでの時間です。

- 音声は 48kHz から 16kHz モノラル WAV に変換し、サーバー側保存なし（`store: false`）で送信します。ローカルへの音声ファイル保存は行いません。
- Bot 自身の音声がマイクへ回り込んでループしないよう、ヘッドホン・イヤホンの利用を推奨します。
- AI の名前・人格・口調・プロフィールは `prompts/character.md`、返答判断や出力形式のルールは `prompts/system.md` を編集して再起動すると反映されます。
- 暗号化（DAVE）周りの詳細を見たい場合は `.env` に `DEBUG_VOICE=true` を設定してください。
- Bot を動かしているマシンのブラウザで `http://localhost:8787/` を開くと、デバッグ画面でログをリアルタイムに確認できます（タグと文字列で絞り込み可能）。ログには会話内容が含まれるため `127.0.0.1` でのみ待ち受け、他のマシンからは開けません。表示されるのは Bot 起動以降の直近 2000 行で、それ以前は `journalctl` などを参照してください。
- デバッグ画面のアバターは、2D（イラストを Live2D 風に動かす表示。既定）と 3D（VRM）を下部の「表示」で切り替えられます。URL に `?kind=2d` / `?kind=3d` を付けるとそのページだけ切り替わります（例: `http://localhost:8787/?avatar=only&kind=2d`）。どちらも同じ口の形・まばたき・揺れで動きます。
- デバッグ画面には AI の 3D アバター（VRM）も表示されます。口は Discord に実際に流している音声の再生位置に合わせて動き、割り込まれて止まれば口も止まります。黙っている間もまばたきや小さな揺れを続けます。モデルは `avatar/noa.vrm`（`AVATAR_VRM_PATH` で変更可）で、ファイルを置き換えると再起動なしで読み直します。詳しくは [avatar/README.md](avatar/README.md) を参照してください。「口の遅れ」は Discord で声が聞こえるまでの遅れに口を合わせる調整です。`http://localhost:8787/?avatar=only` はアバターだけを透過背景で表示します（OBS などでの取り込み用）。
- アバターには、話している内容を声に合わせて胸元に出す「ふきだし」があります（割り込まれたら話せたところで止まります。拡大や移動をしてもアバターについていきます）。画面のチェックボックスで切り替えられ、URL に `bubble=on` / `bubble=off` を付けるとそのページだけ指定できます。
- 話している間、口からアセンブリコードが流れ出る演出があります（量は声の大きさに合わせます）。画面の「アセンブリ」のチェックで切り替えられ、URL に `asm=on` / `asm=off` を付けるとそのページだけ指定できます。
- アバターの右上のボタンで、拡大・縮小（「＋」「−」、ホイールでも可）と「最大化」（画面いっぱいに表示。Esc かもう一度押すと戻る。アバターのダブルクリックでも切り替え）ができます。ドラッグで移動でき、「元に戻す」で倍率と位置が戻ります。倍率と位置はブラウザに保存されます。URL に `zoom=2&x=0&y=0.3` のように付けると、そのページだけ倍率（`0.5`〜`6`）と位置（右・下が正、画面の幅・高さに対する割合）を指定できます（例: `?avatar=only&zoom=2&y=0.3&bubble=on`）。

## コマンド

- `npm run setup`: 認証情報を対話形式で入力し `.env` に保存
- `npm run dev`: TypeScript をビルドして起動
- `npm run build`: `dist/` へビルド
- `npm start`: ビルド済みの `dist/index.js` を起動
- `npm run typecheck`: 型チェックのみ実行
- `npm test`: ビルド後にテストを実行

## 構成

- `src/index.ts`: エントリポイントと終了シグナル処理
- `src/config.ts`: 環境変数の読み込み・検証・秘密情報マスキング
- `src/discord.ts`: スラッシュコマンド登録、VC の自動参加・追従・自動退出、文字起こし・返答・再生呼び出し
- `src/chatFeed.ts`: テキストチャットの直近投稿の保持、返答プロンプト用の一覧、添付（画像・PDF・テキスト）の取得
- `src/chatLogger.ts`: Discord チャット向けログのフィルタリング・バッチ送信・文字数分割
- `src/voiceLogger.ts`: ユーザー別 Opus 受信、デコード、発話切り出し、ログ整形
- `src/voiceReceiver.ts`: パディングのみ・DAVE 鍵交換前など、音声として読めない RTP パケットの除外
- `src/transcriber.ts`: 16kHz WAV 変換と Gemini Interactions API による文字起こし
- `src/responder.ts`: 直近履歴の時系列管理、デバウンス＋最大待ち時間制御、Gemini Interactions API による返答生成
- `src/japanTime.ts`: プロンプトに渡す日本時間の日付・時刻の整形
- `src/voiceFloor.ts`: 20ms PCM 音量からのリアルタイム発話・隙間検出、バージイン判定
- `src/bargeIn.ts`: 再生中に重なった声が発話か笑い声かの判定（進行中の発話の文字起こし）
- `src/speaker.ts`: Gemini Interactions API によるストリーミング音声合成、48kHz ステレオ PCM 変換、隙間待ち・取り下げ・割り込み停止付き再生
- `scripts/setup-env.mjs`: 認証情報の対話入力・検証と `.env` への保存
- `prompts/character.md`: AI の名前・人格・口調・アバター方針などのキャラクター設定
- `prompts/system.md`: 返答判断・出力形式などのシステムプロンプト
