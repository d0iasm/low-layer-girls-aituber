// A stage effect of the avatar panel: while the AI speaks, assembly code streams out of its mouth.
//
// It knows nothing about how the avatar is drawn. Each frame it is told where the mouth is and how
// far it is open, and it lets lines of code fly out of that point, more of them for a louder voice.

const ENABLED_KEY = "noa-debug-avatar-asm";
// Lines per second with the mouth fully open.
const RATE = 5.5;
const QUIET = 0.12;
const MAX_LIVE = 28;

// Short pieces that mean something when read in order. All are real instructions in the usual
// syntax of their assembler (x86-64 in NASM syntax unless noted).
const SNIPPETS = [
  // return 0
  ["xor eax, eax", "ret"],
  // a stack frame
  ["push rbp", "mov rbp, rsp", "sub rsp, 16", "leave", "ret"],
  // write(1, msg, 13) on Linux
  ["mov eax, 1", "mov edi, 1", "lea rsi, [rel msg]", "mov edx, 13", "syscall"],
  // exit(0) on Linux
  ["mov eax, 60", "xor edi, edi", "syscall"],
  // stop the CPU for good
  ["cli", ".halt:", "hlt", "jmp .halt"],
  // NOR from what x86 has
  ["or rax, rbx", "not rax"],
  // NOR where it is one instruction (MIPS)
  ["nor $t0, $t1, $t2"],
  // memcpy
  ["mov rcx, rdx", "rep movsb"],
  // strlen
  ["xor eax, eax", ".next:", "cmp byte [rdi+rax], 0", "je .done", "inc rax", "jmp .next", ".done:", "ret"],
  // a spinlock
  [".spin:", "pause", "lock bts dword [rdi], 0", "jc .spin"],
  // flush the TLB
  ["mov rax, cr3", "mov cr3, rax"],
  // read the time stamp counter
  ["rdtsc", "shl rdx, 32", "or rax, rdx"],
  // return from an interrupt handler
  ["pop rax", "iretq"],
  // load the interrupt table and let interrupts in
  ["lidt [rel idtr]", "sti"],
  // enter the kernel and come back
  ["swapgs", "sysretq"],
  // exit(0) on RISC-V Linux
  ["li a7, 93", "li a0, 0", "ecall"],
  // a function return on AArch64
  ["mov w0, #0", "ret"],
  ["cpuid"], ["nop"], ["int3"], ["ud2"], ["popcnt rax, rdi"], ["xchg rax, rbx"], ["lea rax, [rdi+rsi*4]"],
];

export function createAsmStream({ layer, toggle }) {
  // ?asm=on or ?asm=off decides for one page; otherwise the checkbox's choice is remembered.
  let enabled = true;
  try { enabled = localStorage.getItem(ENABLED_KEY) !== "0"; } catch {}
  const asked = new URLSearchParams(location.search).get("asm");
  if (asked === "on" || asked === "off") enabled = asked === "on";
  if (toggle) {
    toggle.checked = enabled;
    toggle.addEventListener("change", () => {
      enabled = toggle.checked;
      try { localStorage.setItem(ENABLED_KEY, enabled ? "1" : "0"); } catch {}
      if (!enabled) layer.replaceChildren();
    });
  }

  let budget = 0;
  let last = 0;
  let snippet = [];
  let line = 0;
  let side = 1;

  function nextLine() {
    if (line >= snippet.length) {
      snippet = SNIPPETS[Math.floor(Math.random() * SNIPPETS.length)];
      line = 0;
    }
    return snippet[line++];
  }

  function emit(anchor, open) {
    const element = document.createElement("span");
    element.className = "asm-line";
    element.textContent = nextLine();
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
      { duration: 1900 + 900 * Math.random(), easing: "cubic-bezier(0.2, 0.6, 0.3, 1)", fill: "forwards" },
    );
    animation.onfinish = animation.oncancel = () => element.remove();
  }

  return {
    get enabled() { return enabled; },
    /** Call once per drawn frame with the mouth's place ({x, y} fractions of the layer) and opening. */
    update(now, anchor, open) {
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      if (!enabled || !anchor || !(open > QUIET)) {
        budget = Math.min(budget, 0.5);
        return;
      }
      budget += open * RATE * dt;
      while (budget >= 1) {
        budget -= 1;
        if (layer.childElementCount < MAX_LIVE) emit(anchor, open);
      }
    },
  };
}
