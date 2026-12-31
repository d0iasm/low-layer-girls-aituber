"use strict";
// The context tab: what the models were given to make the newest reply, how large it was, what
// came back and how long it took. Only the newest reply is shown; each new one replaces it.
// Used by the tab in index.html and by the page of its own (context.html, served at /context).
(() => {
  const panel = document.getElementById("context-panel");
  if (!panel) return;
  const standalone = panel.hasAttribute("data-standalone");
  const FOLD_KEY = "noa-debug-context-folds";

  const style = document.createElement("style");
  style.textContent = `
    #context-panel { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--bg); }
    #context-panel[hidden] { display: none; }
    .cx-bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; padding: 8px 16px;
      background: var(--panel); border-bottom: 1px solid var(--line); font-size: 13px;
    }
    .cx-bar label { display: flex; align-items: center; gap: 4px; color: var(--muted); cursor: pointer; }
    .cx-bar a { color: var(--accent); }
    .cx-bar .cx-spacer { flex: 1; }
    .cx-badge { padding: 1px 10px; border-radius: 999px; font-weight: 600; color: #fff; background: var(--c-dim); }
    .cx-badge[data-status="generating"] { background: var(--c-warn); }
    .cx-badge[data-status="replied"] { background: var(--c-reply); }
    .cx-badge[data-status="error"] { background: var(--c-error); }
    .cx-conn { display: flex; align-items: center; gap: 6px; color: var(--muted); }
    .cx-conn::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--c-dim); }
    .cx-conn[data-state="open"]::before { background: var(--c-text); }
    .cx-conn[data-state="closed"]::before { background: var(--c-error); }
    .cx-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 16px 48px; }
    .cx-empty { color: var(--muted); padding: 12px 0; }
    .cx-cards { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
    .cx-card {
      flex: 1 1 150px; min-width: 150px; padding: 10px 12px; border: 1px solid var(--line);
      border-radius: 8px; background: var(--panel);
    }
    .cx-card.cx-wide { flex: 2 1 280px; }
    .cx-card h3 { margin: 0 0 2px; font-size: 12px; font-weight: 400; color: var(--muted); }
    .cx-big { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .cx-sub { font-size: 12px; color: var(--muted); }
    .cx-meter { height: 6px; margin-top: 6px; border-radius: 3px; background: var(--line); overflow: hidden; }
    .cx-meter > i { display: block; height: 100%; background: var(--accent); }
    .cx-trend svg { display: block; width: 100%; height: 44px; margin-top: 4px; }
    .cx-trend polyline { fill: none; stroke: var(--accent); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
    .cx-block { margin-bottom: 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
    .cx-block > h2 {
      display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 0; padding: 8px 12px;
      font-size: 14px; border-bottom: 1px solid var(--line);
    }
    .cx-block > h2 span { font-size: 12px; font-weight: 400; color: var(--muted); }
    .cx-group { padding: 6px 12px 2px; font-size: 12px; color: var(--muted); }
    .cx-head, .cx-block summary {
      display: grid; grid-template-columns: minmax(0, 1fr) 8ch 13ch minmax(60px, 22%); gap: 10px;
      align-items: center; padding: 3px 12px;
    }
    .cx-head { font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--line); }
    .cx-block summary { cursor: pointer; list-style: none; }
    .cx-block summary::-webkit-details-marker { display: none; }
    .cx-block summary:hover { background: var(--row-hover); }
    .cx-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cx-name::before { content: "▸"; display: inline-block; width: 1.2em; color: var(--muted); }
    details[open] > summary .cx-name::before { content: "▾"; }
    .cx-num { text-align: right; font-variant-numeric: tabular-nums; }
    .cx-share { height: 6px; border-radius: 3px; background: var(--line); overflow: hidden; }
    .cx-share > i { display: block; height: 100%; background: var(--accent); opacity: 0.75; }
    .cx-block pre {
      margin: 2px 12px 10px; padding: 8px 10px; border-radius: 6px; background: var(--bg);
      border: 1px solid var(--line); white-space: pre-wrap; overflow-wrap: anywhere;
      font: 13px/1.55 ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono CJK JP", monospace;
    }
    .cx-total { font-weight: 600; border-top: 1px solid var(--line); }
    .cx-head .cx-name::before { content: ""; }
    .cx-files { display: flex; flex-wrap: wrap; gap: 10px; padding: 6px 12px 10px; }
    .cx-files figure { margin: 0; font-size: 12px; color: var(--muted); }
    .cx-files img { display: block; max-width: 260px; max-height: 200px; border: 1px solid var(--line); border-radius: 6px; }
    .cx-note { padding: 6px 12px 10px; font-size: 12px; color: var(--muted); }
    .cx-error { color: var(--c-error); }
  `;
  document.head.append(style);

  const STATUS = {
    generating: "生成中",
    replied: "返答した",
    skipped: "返答を見送った",
    superseded: "返答を取り下げた（次の発話が来た）",
    aborted: "中止した",
    error: "エラー",
  };
  const CALL_TITLE = { reply: "返答の生成", look: "添付を開いたあとの生成（2 回目）" };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const num = (value) => (value === null || value === undefined ? "–" : Math.round(value).toLocaleString("ja-JP"));
  const seconds = (ms) => (ms === null || ms === undefined ? "–" : `${(ms / 1000).toFixed(2)} 秒`);
  const clock = new Intl.DateTimeFormat("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  const time = (iso) => clock.format(new Date(iso));

  let folds = {};
  try { folds = JSON.parse(localStorage.getItem(FOLD_KEY) || "{}") || {}; } catch {}
  const saveFolds = () => { try { localStorage.setItem(FOLD_KEY, JSON.stringify(folds)); } catch {} };

  const bar = el("div", "cx-bar");
  const badge = el("span", "cx-badge", "待機中");
  const title = el("span");
  const pauseLabel = el("label");
  const pause = el("input");
  pause.type = "checkbox";
  pauseLabel.title = "読んでいる間、新しい生成で置き換えないようにします";
  pauseLabel.append(pause, "更新を止める");
  const conn = el("span", "cx-conn", "接続中…");
  bar.append(badge, title, el("span", "cx-spacer"), pauseLabel);
  if (!standalone) {
    const link = el("a", "", "別タブで開く");
    link.href = "context";
    link.target = "_blank";
    link.rel = "noopener";
    bar.append(link);
  }
  bar.append(conn);
  const scroll = el("div", "cx-scroll");
  scroll.append(el("div", "cx-empty", "読み込み中…"));
  panel.append(bar, scroll);

  // A folded or opened item stays that way across updates: the state is kept by item, not by element.
  function fold(key, openByDefault, summary, body) {
    const details = el("details");
    details.open = key in folds ? Boolean(folds[key]) : openByDefault;
    details.addEventListener("toggle", () => {
      if (!details.isConnected) return;
      folds[key] = details.open;
      saveFolds();
    });
    details.append(summary, body);
    return details;
  }

  function row(tag, className, name, chars, tokens, share) {
    const line = el(tag, className);
    const meter = el("span", "cx-share");
    if (share !== null) {
      const fill = el("i");
      fill.style.width = `${Math.max(0, Math.min(100, share * 100)).toFixed(1)}%`;
      meter.append(fill);
    }
    line.append(el("span", "cx-name", name), el("span", "cx-num", chars), el("span", "cx-num", tokens), share === null ? el("span") : meter);
    return line;
  }

  function sectionRows(parent, callKey, group, sections, totalChars) {
    if (sections.length === 0) return;
    parent.append(el("div", "cx-group", group));
    for (const section of sections) {
      const summary = row(
        "summary", "", section.label, num(section.chars),
        section.estimatedTokens === null ? "–" : `約 ${num(section.estimatedTokens)}`,
        totalChars > 0 ? section.chars / totalChars : 0,
      );
      parent.append(fold(`${callKey}:${section.key}`, false, summary, el("pre", "", section.text)));
    }
  }

  function usageLine(usage) {
    if (!usage) return "使用量: 応答に含まれていない";
    const parts = [`入力 ${num(usage.inputTokens)}`, `出力 ${num(usage.outputTokens)}`];
    if (usage.thoughtTokens) parts.push(`思考 ${num(usage.thoughtTokens)}`);
    if (usage.cachedTokens) parts.push(`キャッシュ ${num(usage.cachedTokens)}`);
    parts.push(`合計 ${num(usage.totalTokens)}`);
    const modality = usage.inputByModality.map((entry) => `${entry.modality} ${num(entry.tokens)}`).join("、");
    return `トークン（API の使用量）: ${parts.join(" / ")}${modality ? `　入力の内訳: ${modality}` : ""}`;
  }

  function callBlock(call) {
    const block = el("section", "cx-block");
    const heading = el("h2", "", CALL_TITLE[call.kind] || call.kind);
    heading.append(
      el("span", "", call.model),
      el("span", "", `${time(call.startedAt)} 開始`),
      el("span", call.state === "error" ? "cx-error" : "", call.state === "running" ? "生成中…" : call.state === "error" ? `失敗（${seconds(call.durationMs)}）` : `所要 ${seconds(call.durationMs)}`),
    );
    block.append(heading);
    const all = [...call.system, ...call.input];
    const totalChars = all.reduce((sum, section) => sum + section.chars, 0);
    block.append(row("div", "cx-head", "項目（クリックで全文）", "文字数", "トークン（推定）", null));
    sectionRows(block, call.kind, "システム指示（system_instruction）", call.system, totalChars);
    sectionRows(block, call.kind, "入力（input）", call.input, totalChars);
    block.append(row("div", "cx-head cx-total", "合計", num(totalChars), call.usage ? num(call.usage.inputTokens) : "–", null));
    if (call.attachments.length > 0) {
      block.append(el("div", "cx-group", `添付（${call.attachments.length} 件）`));
      const files = el("div", "cx-files");
      for (const attachment of call.attachments) {
        const figure = el("figure");
        if (attachment.dataUrl) {
          const image = el("img");
          image.src = attachment.dataUrl;
          image.alt = "";
          figure.append(image);
        }
        figure.append(el("figcaption", "", `${attachment.mimeType}・${num(attachment.bytes / 1024)} KB`));
        files.append(figure);
      }
      block.append(files);
    }
    block.append(el("div", "cx-note", `${usageLine(call.usage)}　合計のトークン数は API の値、項目ごとの値は文字数から割り振った推定です。`));
    if (call.error) {
      block.append(el("pre", "cx-error", call.error));
    } else if (call.state !== "running") {
      const summary = el("summary");
      summary.append(el("span", "cx-name", "モデルの応答（指示を取り除く前）"));
      block.append(fold(`${call.kind}:output`, true, summary, el("pre", "", call.output ?? "（空の応答）")));
    }
    return block;
  }

  function speechBlock(speech, index) {
    const block = el("section", "cx-block");
    const heading = el("h2", "", "音声合成に渡した内容");
    heading.append(
      el("span", "", `${speech.model}・声 ${speech.voice}`),
      el("span", "", `${time(speech.startedAt)} 開始`),
      el("span", "", `最初の音まで ${seconds(speech.firstAudioMs)}`),
      el("span", speech.state === "error" ? "cx-error" : "", speech.state === "running" ? "合成中…" : `全体 ${seconds(speech.durationMs)}`),
    );
    const summary = row("summary", "", "読み上げる文字列", num(speech.chars), speech.usage ? num(speech.usage.inputTokens) : "–", null);
    block.append(heading, row("div", "cx-head", "項目", "文字数", "トークン（API）", null), fold(`speech:${index}`, true, summary, el("pre", "", speech.text)));
    block.append(el("div", `cx-note${speech.error ? " cx-error" : ""}`, speech.error ?? usageLine(speech.usage)));
    return block;
  }

  function card(titleText, big, sub, className) {
    const node = el("div", `cx-card${className ? ` ${className}` : ""}`);
    node.append(el("h3", "", titleText), el("div", "cx-big", big));
    if (sub) node.append(el("div", "cx-sub", sub));
    return node;
  }

  function trendCard(trend) {
    const points = trend.filter((point) => point.inputTokens !== null);
    const node = el("div", "cx-card cx-wide cx-trend");
    node.append(el("h3", "", `入力トークンの推移（この起動以降の直近 ${trend.length} 回）`));
    if (points.length < 2) {
      node.append(el("div", "cx-sub", "2 回以上の生成で表示します"));
      return node;
    }
    const values = points.map((point) => point.inputTokens);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 100 40");
    svg.setAttribute("preserveAspectRatio", "none");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    line.setAttribute("points", values.map((value, index) => `${((index / (values.length - 1)) * 100).toFixed(2)},${(38 - ((value - min) / span) * 36).toFixed(2)}`).join(" "));
    svg.append(line);
    const first = values[0];
    const last = values[values.length - 1];
    const change = last - first;
    node.append(svg, el("div", "cx-sub", `最小 ${num(min)}・最大 ${num(max)}・最初 ${num(first)} → 最新 ${num(last)}（${change >= 0 ? "+" : "−"}${num(Math.abs(change))}）`));
    return node;
  }

  function render(snapshot) {
    const turn = snapshot.turn;
    badge.dataset.status = turn ? turn.status : "";
    badge.textContent = turn ? STATUS[turn.status] || turn.status : "待機中";
    title.textContent = turn ? `起動から ${turn.id} 回目の生成・${time(turn.startedAt)}` : "";
    const nodes = [];
    if (!turn) {
      nodes.push(el("div", "cx-empty", "まだ生成がありません。誰かが話すと、ここに最新の 1 回分が出ます。"));
    } else {
      const last = turn.calls[turn.calls.length - 1];
      const usage = last ? last.usage : null;
      const cards = el("div", "cx-cards");
      const limit = snapshot.inputTokenLimit;
      const input = usage ? usage.inputTokens : null;
      const inputCard = card("入力トークン（API の使用量）", num(input),
        limit && input !== null ? `上限 ${num(limit)} の ${((input / limit) * 100).toFixed(2)}%` : limit ? `上限 ${num(limit)}` : "モデルの上限は取得できていない");
      if (limit && input !== null) {
        const meter = el("div", "cx-meter");
        const fill = el("i");
        fill.style.width = `${Math.min(100, (input / limit) * 100).toFixed(2)}%`;
        meter.append(fill);
        inputCard.append(meter);
      }
      const outputTokens = turn.calls.reduce((sum, call) => sum + (call.usage?.outputTokens ?? 0), 0);
      const thought = turn.calls.reduce((sum, call) => sum + (call.usage?.thoughtTokens ?? 0), 0);
      const running = turn.calls.some((call) => call.state === "running");
      const generation = turn.calls.reduce((sum, call) => sum + (call.durationMs ?? 0), 0);
      const speech = turn.speechCalls[turn.speechCalls.length - 1];
      cards.append(
        inputCard,
        card("出力トークン", usage ? num(outputTokens) : "–", thought ? `ほかに思考 ${num(thought)}` : ""),
        card("生成にかかった時間", running ? "生成中…" : seconds(generation), turn.calls.length > 1 ? `${turn.calls.length} 回の生成の合計` : ""),
        card("音声合成", speech ? seconds(speech.firstAudioMs) : "–", speech ? "最初の音が届くまで" : "この回は合成していない"),
        trendCard(snapshot.trend),
      );
      nodes.push(cards);
      for (const call of turn.calls) nodes.push(callBlock(call));
      if (turn.speech !== null) {
        const block = el("section", "cx-block");
        block.append(el("h2", "", "話すことにしたセリフ（指示を取り除いたあと）"), el("pre", "", turn.speech));
        block.querySelector("pre").style.marginTop = "10px";
        nodes.push(block);
      }
      turn.speechCalls.forEach((speechCall, index) => nodes.push(speechBlock(speechCall, index)));
    }
    // Rebuilt in one step, then put back where the reader was.
    const top = scroll.scrollTop;
    scroll.replaceChildren(...nodes);
    scroll.scrollTop = top;
  }

  let shown = -1;
  let wanted = 0;
  let loading = false;
  async function refresh() {
    if (loading || pause.checked || wanted === shown) return;
    loading = true;
    try {
      const response = await fetch("api/context", { cache: "no-store" });
      const snapshot = await response.json();
      shown = snapshot.version;
      render(snapshot);
    } catch {
      // The next notice, or the reconnect, tries again.
    } finally {
      loading = false;
    }
    if (wanted > shown) setTimeout(refresh, 100);
  }
  pause.addEventListener("change", () => { if (!pause.checked) refresh(); });

  function connect() {
    const source = new EventSource("api/context/stream");
    source.onopen = () => { conn.dataset.state = "open"; conn.textContent = "自動更新中"; };
    source.onmessage = (event) => {
      const version = Number(event.data);
      // After a restart of the bot the numbers start over: show whatever it has now.
      if (version < shown) shown = -1;
      wanted = version;
      refresh();
    };
    source.onerror = () => {
      conn.dataset.state = "closed";
      conn.textContent = "切断（再接続を試行中）";
      source.close();
      setTimeout(connect, 2000);
    };
  }
  connect();
})();
