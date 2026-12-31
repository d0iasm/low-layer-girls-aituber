// A stage effect of the avatar panel: while the AI speaks, the source of a program streams out of
// its mouth, line by line, and piles up on a board behind the avatar until the program is whole.
// Then what the program prints is shown under it.
//
// It knows nothing about how the avatar is drawn. Each frame it is told where the mouth is, and
// the bot sends the lines (more of them for a louder voice). The bot chooses the program and keeps
// the on/off state and the language, so that the AI knows what came out of its own mouth: see
// src/asmStream.ts. The programs are whole and really run: see src/codePrograms.ts.

const MAX_LIVE = 28;

const LANGUAGE_LABELS = { asm: "Assembly (x86-64)", c: "C", rust: "Rust", python: "Python", javascript: "JavaScript" };

// Just enough to colour the source: comments, strings, numbers and keywords.
const WORDS = {
  asm: /^(?:r[a-d]x|e[a-d]x|[a-d][lh]|[re]?[sd]il?|[re]?[sb]pl?|r(?:8|9|1[0-5])[dwb]?|rip)$/,
  c: /^(?:int|char|const|unsigned|bool|size_t|void|for|if|else|while|return|continue|break|true|false|struct|static)$/,
  rust: /^(?:fn|let|mut|for|in|match|struct|impl|type|self|Self|Some|None|Option|Vec|String|u64|usize|i32|if|else|while|return)$/,
  python: /^(?:def|while|for|in|if|else|elif|return|yield|print|range|len|max|list|str|and|or|not|import|None|True|False)$/,
  javascript: /^(?:function|const|let|var|for|of|in|if|else|return|while|new|true|false|null|undefined)$/,
};
const COMMENT = { asm: "#", python: "#", c: "//", rust: "//", javascript: "//" };

function tokenize(text, language) {
  const tokens = [];
  const comment = COMMENT[language] ?? "//";
  const words = WORDS[language];
  let rest = text;
  let first = true;
  const pattern = /^(?:(\s+)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(0x[0-9a-fA-F]+|\d+)|([A-Za-z_.$][\w.$]*:?!?)|(.))/;
  while (rest !== "") {
    if (rest.startsWith(comment)) {
      tokens.push(["comment", rest]);
      break;
    }
    const match = pattern.exec(rest);
    if (!match) break;
    const [whole, space, string, number, word, other] = match;
    if (space) tokens.push(["", space]);
    else if (string) tokens.push(["string", string]);
    else if (number) tokens.push(["number", number]);
    else if (word) {
      let kind = "";
      if (language === "asm") {
        if (word.endsWith(":")) kind = "label";
        else if (word.startsWith(".")) kind = "directive";
        else if (words.test(word)) kind = "register";
        else if (first) kind = "keyword";
      } else if (word.startsWith("#") || words?.test(word.replace(/!$/, ""))) {
        kind = "keyword";
      }
      tokens.push([kind, word]);
      first = false;
    } else {
      // The C preprocessor line reads as one keyword.
      if (first && other === "#" && language === "c") {
        tokens.push(["keyword", rest]);
        break;
      }
      tokens.push(["", other]);
    }
    rest = rest.slice(whole.length);
  }
  return tokens;
}

function codeLine(text, language, number) {
  const row = document.createElement("div");
  row.className = "code-row";
  const gutter = document.createElement("span");
  gutter.className = "code-number";
  gutter.textContent = String(number);
  const code = document.createElement("span");
  code.className = "code-text";
  for (const [kind, piece] of tokenize(text, language)) {
    if (kind === "") {
      code.append(piece);
    } else {
      const span = document.createElement("span");
      span.className = `tok-${kind}`;
      span.textContent = piece;
      code.append(span);
    }
  }
  row.append(gutter, code);
  return row;
}

export function createAsmStream({ layer, board, toggle, select }) {
  // The bot decides whether the effect is on and in which language (it also tells the AI, and the
  // AI can switch it); the checkbox and the list ask the bot to change it. ?asm=on or ?asm=off
  // overrides the on/off for one page only.
  const asked = new URLSearchParams(location.search).get("asm");
  const forced = asked === "on" || asked === "off" ? asked === "on" : null;
  let enabled = forced ?? true;
  let language = "asm";
  let anchor = null;
  let side = 1;
  /** The id of the program on the board, and how many of its lines are there. */
  let programId = null;
  let shown = 0;

  const head = board?.querySelector("[data-code-head]");
  const body = board?.querySelector("[data-code-body]");
  const result = board?.querySelector("[data-code-output]");
  const scroller = board?.querySelector("[data-code-scroll]");
  const toEnd = () => {
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  };

  function show() {
    if (toggle) {
      toggle.checked = enabled;
      toggle.disabled = forced !== null;
      if (forced !== null) toggle.title = "このページは URL の asm= で指定されています";
    }
    if (select) select.value = language;
    if (board) board.hidden = !enabled || programId === null;
    toEnd();
    if (!enabled) layer.replaceChildren();
  }

  function clearBoard() {
    programId = null;
    shown = 0;
    body?.replaceChildren();
    if (result) {
      result.hidden = true;
      result.replaceChildren();
    }
    if (board) board.hidden = true;
  }

  function showHead(program) {
    if (!head) return;
    const label = LANGUAGE_LABELS[program.language] ?? program.language;
    head.textContent = `${label} — ${program.title}  ${shown}/${program.total}`;
  }

  /** Puts line `index` of `program` on the board. Index 0 starts a new program. */
  function stack(program, index, text, fresh) {
    if (!board || !body) return;
    if (index === 0 || program.id !== programId) {
      clearBoard();
      programId = program.id;
    }
    if (index < shown) return;
    const row = codeLine(text, program.language, index + 1);
    if (fresh) row.dataset.fresh = "";
    body.append(row);
    shown = index + 1;
    showHead(program);
    board.hidden = !enabled;
    toEnd();
  }

  function showOutput(output) {
    if (!result) return;
    result.replaceChildren();
    const title = document.createElement("div");
    title.className = "code-output-title";
    title.textContent = "$ 実行結果";
    const text = document.createElement("div");
    text.className = "code-output-text";
    text.textContent = output.replace(/\n$/, "");
    result.append(title, text);
    result.hidden = false;
    toEnd();
  }

  async function ask(change) {
    try {
      const response = await fetch("api/avatar/effects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(change),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const state = await response.json();
      if (forced === null) enabled = state.asm;
      setLanguage(state.lang);
    } catch (error) {
      console.error(error);
    }
    show();
  }
  toggle?.addEventListener("change", () => ask({ asm: toggle.checked }));
  select?.addEventListener("change", () => ask({ lang: select.value }));

  function setLanguage(value) {
    if (typeof value !== "string" || value === language) return;
    language = value;
    // The bot starts a program of the new language from the top.
    clearBoard();
  }
  show();

  function fly(text, anchor, open) {
    const element = document.createElement("span");
    element.className = "asm-line";
    element.textContent = text.trim();
    element.style.left = `${(anchor.x * 100).toFixed(2)}%`;
    element.style.top = `${(anchor.y * 100).toFixed(2)}%`;
    layer.append(element);
    // Out to the sides and upward, alternating left and right, and never straight down: the
    // speech bubble is on the chest.
    side = -side;
    const frame = layer.parentElement?.parentElement ?? layer;
    const reach = Math.min(frame.clientWidth, frame.clientHeight) * (0.3 + 0.2 * Math.random()) * (0.7 + 0.3 * open);
    const angle = (-0.3 + 1.5 * Math.random() ** 1.3);
    const dx = side * Math.cos(angle) * reach;
    const dy = -Math.sin(angle) * reach;
    const tilt = side * (4 - 14 * Math.random());
    const at = (t, scale) =>
      `translate(calc(-50% + ${(dx * t).toFixed(1)}px), calc(-50% + ${(dy * t).toFixed(1)}px)) rotate(${(tilt * t).toFixed(1)}deg) scale(${scale})`;
    const animation = element.animate(
      [
        { transform: at(0, 0.3), opacity: 0 },
        { transform: at(0.3, 1), opacity: 1, offset: 0.18 },
        { transform: at(0.8, 1.05), opacity: 0.9, offset: 0.7 },
        { transform: at(1, 1.1), opacity: 0 },
      ],
      { duration: 1500 + 700 * Math.random(), easing: "cubic-bezier(0.2, 0.6, 0.3, 1)", fill: "forwards" },
    );
    animation.onfinish = animation.oncancel = () => element.remove();
  }

  return {
    get enabled() { return enabled; },
    get language() { return language; },
    /** The bot reports whether the effect is on, and in which language. */
    setState(state) {
      if (forced === null && typeof state.asm === "boolean") enabled = state.asm;
      setLanguage(state.lang);
      show();
    },
    /** Call once per drawn frame with the mouth's place ({x, y} fractions of the layer). */
    place(mouth) {
      anchor = mouth;
    },
    /** A line of the program comes out of the mouth, as far as it is open (0..1), and piles up. */
    line({ program, index, text }, open = 1) {
      stack(program, index, text, true);
      if (!enabled || !anchor || text.trim() === "" || layer.childElementCount >= MAX_LIVE) return;
      fly(text, anchor, open);
    },
    /** The program is whole: show what it prints. */
    done({ id, output }) {
      if (id === programId) showOutput(output);
    },
    /** What had piled up before this page opened. */
    restore({ program, lines, output }) {
      clearBoard();
      lines.forEach((text, index) => stack(program, index, text, false));
      if (typeof output === "string") showOutput(output);
      show();
    },
    /** A line flies out without piling up (the mouth test). */
    emit(text, open = 1) {
      if (!enabled || !anchor || layer.childElementCount >= MAX_LIVE) return;
      fly(text, anchor, open);
    },
  };
}
