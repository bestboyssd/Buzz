const CLIENT_LATEX_SYMBOL_MAP: Record<string, string> = {
  pi: "π",
  Pi: "Π",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  Gamma: "Γ",
  delta: "δ",
  Delta: "Δ",
  epsilon: "ε",
  varepsilon: "ε",
  zeta: "ζ",
  eta: "η",
  theta: "θ",
  Theta: "Θ",
  vartheta: "ϑ",
  iota: "ι",
  kappa: "κ",
  lambda: "λ",
  Lambda: "Λ",
  mu: "μ",
  nu: "ν",
  xi: "ξ",
  Xi: "Ξ",
  rho: "ρ",
  sigma: "σ",
  Sigma: "Σ",
  tau: "τ",
  upsilon: "υ",
  phi: "φ",
  Phi: "Φ",
  varphi: "ϕ",
  chi: "χ",
  psi: "ψ",
  Psi: "Ψ",
  omega: "ω",
  Omega: "Ω",
  times: "×",
  div: "÷",
  cdot: "·",
  pm: "±",
  mp: "∓",
  approx: "≈",
  sim: "∼",
  simeq: "≃",
  cong: "≅",
  equiv: "≡",
  neq: "≠",
  ne: "≠",
  leq: "≤",
  le: "≤",
  geq: "≥",
  ge: "≥",
  ll: "≪",
  gg: "≫",
  propto: "∝",
  infty: "∞",
  partial: "∂",
  nabla: "∇",
  forall: "∀",
  exists: "∃",
  nexists: "∄",
  in: "∈",
  notin: "∉",
  ni: "∋",
  subset: "⊂",
  supset: "⊃",
  subseteq: "⊆",
  supseteq: "⊇",
  cup: "∪",
  cap: "∩",
  emptyset: "∅",
  varnothing: "∅",
  rightarrow: "→",
  to: "→",
  leftarrow: "←",
  leftrightarrow: "↔",
  Rightarrow: "⇒",
  Leftarrow: "⇐",
  Leftrightarrow: "⇔",
  iff: "⇔",
  mapsto: "↦",
  sum: "∑",
  prod: "∏",
  int: "∫",
  oint: "∮",
  therefore: "∴",
  because: "∵",
  angle: "∠",
  perp: "⊥",
  parallel: "∥",
  triangle: "△",
  degree: "°",
  circ: "°",
  ldots: "…",
  cdots: "⋯",
  dots: "…",
  quad: " ",
  qquad: "  ",
};

const CLIENT_SUPERSCRIPT_MAP: Record<string, string> = {
  "0": "⁰",
  "1": "¹",
  "2": "²",
  "3": "³",
  "4": "⁴",
  "5": "⁵",
  "6": "⁶",
  "7": "⁷",
  "8": "⁸",
  "9": "⁹",
  "+": "⁺",
  "-": "⁻",
  "=": "⁼",
  "(": "⁽",
  ")": "⁾",
  n: "ⁿ",
  i: "ⁱ",
  "°": "°",
};

const CLIENT_SUBSCRIPT_MAP: Record<string, string> = {
  "0": "₀",
  "1": "₁",
  "2": "₂",
  "3": "₃",
  "4": "₄",
  "5": "₅",
  "6": "₆",
  "7": "₇",
  "8": "₈",
  "9": "₉",
  "+": "₊",
  "-": "₋",
  "=": "₌",
  "(": "₍",
  ")": "₎",
  a: "ₐ",
  e: "ₑ",
  i: "ᵢ",
  o: "ₒ",
  r: "ᵣ",
  u: "ᵤ",
  v: "ᵥ",
  x: "ₓ",
};

function convertClientLatexSegment(rawSeg: string): string {
  let s = rawSeg;
  s = s.replace(/\\(?:text|textbf|textit|mathrm|mathbf|mathit|mathcal|mathbb|operatorname)\s*\{([^{}]*)\}/g, "$1");
  s = s.replace(/\\left\s*([([\]{}|.])/g, "$1").replace(/\\right\s*([([\]{}|.])/g, "$1");
  for (let pass = 0; pass < 2; pass++) {
    s = s.replace(/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, (_m, num, den) => {
      const n = String(num).trim();
      const d = String(den).trim();
      const nClean = /^[a-zA-Z0-9π]+$/.test(n) ? n : `(${n})`;
      const dClean = /^[a-zA-Z0-9π]+$/.test(d) ? d : `(${d})`;
      return `${nClean}/${dClean}`;
    });
  }
  s = s.replace(/\\sqrt\s*\[([^\]]+)\]\s*\{([^{}]+)\}/g, (_m, root, arg) => {
    const rSup = String(root)
      .trim()
      .split("")
      .map((c) => CLIENT_SUPERSCRIPT_MAP[c] || c)
      .join("");
    const a = String(arg).trim();
    return /^[a-zA-Z0-9π]+$/.test(a) ? `${rSup}√${a}` : `${rSup}√(${a})`;
  });
  s = s.replace(/\\sqrt\s*\{([^{}]+)\}/g, (_m, arg) => {
    const a = String(arg).trim();
    return /^[a-zA-Z0-9π]+$/.test(a) ? `√${a}` : `√(${a})`;
  });
  s = s.replace(/\\([a-zA-Z]+)(?![a-zA-Z])/g, (full, cmd) => {
    return CLIENT_LATEX_SYMBOL_MAP[cmd] !== undefined ? CLIENT_LATEX_SYMBOL_MAP[cmd] : full;
  });
  s = s.replace(/\^\{([^{}]+)\}/g, (_full, exp) => {
    const chars = String(exp).trim().split("");
    if (chars.every((c) => CLIENT_SUPERSCRIPT_MAP[c] !== undefined)) {
      return chars.map((c) => CLIENT_SUPERSCRIPT_MAP[c]).join("");
    }
    return `^(${exp})`;
  });
  s = s.replace(/\^([0-9+\-ni°])/g, (_full, ch) => CLIENT_SUPERSCRIPT_MAP[ch] || `^${ch}`);
  s = s.replace(/_\{([^{}]+)\}/g, (_full, sub) => {
    const chars = String(sub).trim().split("");
    if (chars.every((c) => CLIENT_SUBSCRIPT_MAP[c] !== undefined)) {
      return chars.map((c) => CLIENT_SUBSCRIPT_MAP[c]).join("");
    }
    return `_${sub}`;
  });
  s = s.replace(/_([0-9])/g, (_full, ch) => CLIENT_SUBSCRIPT_MAP[ch] || `_${ch}`);
  s = s.replace(/\\([%$&_{}])/g, "$1");
  s = s.replace(/\\[,;:!]/g, " ");
  return s;
}

export function sanitizeLatexAndMathFormatting(raw: string): string {
  if (!raw) return "";
  let out = raw;
  out = out.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner) => convertClientLatexSegment(String(inner).trim()));
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner) => convertClientLatexSegment(String(inner).trim()));
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner) => convertClientLatexSegment(String(inner).trim()));
  out = out.replace(/\$([^$\n]{1,120})\$/g, (full, inner) => {
    const trimmed = String(inner).trim();
    if (!trimmed) return full;
    if (/^\d+(?:\.\d+)?\s+(?:and|or|to|per|each|for|in|at|of|from)\b/i.test(trimmed)) {
      return full;
    }
    return convertClientLatexSegment(trimmed);
  });
  out = out.replace(/\$(?=\s*\\[a-zA-Z]+)/g, "");
  if (out.includes("\\") || out.includes("^") || out.includes("_")) {
    out = convertClientLatexSegment(out);
  }
  return out;
}
