export interface A2uiPosActionCandidate {
  type:
    | "UPDATE_STOCK"
    | "UPDATE_PRICE"
    | "UPDATE_PRODUCT_IMAGE"
    | "ADD_PRODUCT"
    | "DELETE_PRODUCT"
    | "UPDATE_BILL"
    | "DELETE_BILL"
    | "PURGE_STORE_DATA"
    | "ADD_TRANSACTION"
    | "ADD_EXPENSE"
    | "DELETE_EXPENSE"
    | "UPDATE_ROLE";
  [key: string]: unknown;
}

export const BUZZ_A2UI_CATALOG_ID =
  "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

export const BUZZ_A2UI_PROTOCOL_VERSION = "v0.9" as const;

export const MAX_A2UI_PRODUCT_STOCK = 10000;
export const MAX_A2UI_BILL_AMOUNT = 10000;
export const MAX_A2UI_SURFACES_PER_MESSAGE = 3;
export const MAX_A2UI_COMPONENTS_PER_SURFACE = 80;
export const MAX_A2UI_NESTING_DEPTH = 12;
export const MAX_A2UI_PAYLOAD_BYTES = 48000;
export const MAX_A2UI_CHOICE_OPTIONS = 40;
export const MAX_A2UI_TABLE_ROWS = 100;
export const MAX_A2UI_CHART_POINTS = 60;

export interface A2uiCreateSurfaceMessage {
  version: "v0.9";
  createSurface: {
    surfaceId: string;
    catalogId: string;
    theme?: Record<string, unknown>;
    sendDataModel?: boolean;
  };
}

export interface A2uiUpdateComponentsMessage {
  version: "v0.9";
  updateComponents: {
    surfaceId: string;
    components: Array<Record<string, unknown>>;
  };
}

export interface A2uiUpdateDataModelMessage {
  version: "v0.9";
  updateDataModel: {
    surfaceId: string;
    path?: string;
    value?: unknown;
  };
}

export interface A2uiDeleteSurfaceMessage {
  version: "v0.9";
  deleteSurface: {
    surfaceId: string;
  };
}

export type A2uiEnvelope =
  | A2uiCreateSurfaceMessage
  | A2uiUpdateComponentsMessage
  | A2uiUpdateDataModelMessage
  | A2uiDeleteSurfaceMessage;

export interface A2uiActionEventPayload {
  name: string;
  surfaceId: string;
  sourceComponentId?: string;
  timestamp?: string;
  context?: Record<string, unknown>;
}

export interface A2uiStoreContextLike {
  products?: Array<{
    id?: string;
    name?: string;
    price?: number;
    stock?: number;
    category?: string;
  }>;
  recentBills?: Array<{
    id?: string;
    total?: number;
    items?: Array<{ name?: string; quantity?: number; price?: number }>;
  }>;
  otherCosts?: Array<{
    id?: string;
    title?: string;
    amount?: number;
    category?: string;
  }>;
  accounts?: Array<{
    uid?: string;
    allUids?: string[];
    displayName?: string;
    email?: string;
    isAdmin?: boolean;
    isSuperAdmin?: boolean;
    role?: string;
  }>;
  currentUser?: {
    uid?: string;
    displayName?: string;
    email?: string;
    isAdmin?: boolean;
    isSuperAdmin?: boolean;
  };
  billsCountToday?: number;
}

export type A2uiActionRouteResult =
  | {
      kind: "blocked";
      reason: string;
    }
  | {
      kind: "local_ui";
      operation: "dismiss" | "reset";
      surfaceId: string;
    }
  | {
      kind: "pos_mutation";
      action: A2uiPosActionCandidate;
      summary: string;
    }
  | {
      kind: "agent_followup";
      prompt: string;
      displayLabel: string;
      actionName: string;
      context: Record<string, unknown>;
    };

const A2UI_ENVELOPE_KEYS = [
  "createSurface",
  "updateComponents",
  "updateDataModel",
  "deleteSurface",
  "surfaceUpdate",
  "beginRendering",
  "dataModelUpdate",
] as const;

const KNOWN_BASIC_ICONS = new Set([
  "accountCircle",
  "add",
  "arrowBack",
  "arrowForward",
  "attachFile",
  "calendarToday",
  "call",
  "camera",
  "check",
  "close",
  "delete",
  "download",
  "edit",
  "event",
  "error",
  "fastForward",
  "favorite",
  "favoriteOff",
  "folder",
  "help",
  "home",
  "info",
  "locationOn",
  "lock",
  "lockOpen",
  "mail",
  "menu",
  "moreVert",
  "moreHoriz",
  "notificationsOff",
  "notifications",
  "pause",
  "payment",
  "person",
  "phone",
  "photo",
  "play",
  "print",
  "refresh",
  "rewind",
  "search",
  "send",
  "settings",
  "share",
  "shoppingCart",
  "skipNext",
  "skipPrevious",
  "star",
  "starHalf",
  "starOff",
  "stop",
  "upload",
  "visibility",
  "visibilityOff",
  "volumeDown",
  "volumeMute",
  "volumeOff",
  "volumeUp",
  "warning",
  "package",
  "inventory",
  "box",
  "receipt",
  "bill",
  "expense",
  "wallet",
  "trendingUp",
  "chart",
  "sales",
  "store",
  "sparkles",
  "rupee",
  "currency",
  "clock",
  "tag",
  "plusCircle",
  "trash",
  "calendar",
  "cart",
]);

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

/**
 * Returns true if an object is a compact AI-authored quick-pick card shorthand
 * (e.g. `{ kicker, title, subtitle, options: [...], confirmLabel, sendTemplate }`)
 * that compiles directly into spec-valid Google A2UI v0.9 envelopes.
 */
export function isCompactA2uiCard(candidate: unknown): candidate is Record<string, unknown> {
  if (!isPlainRecord(candidate)) return false;
  // Never confuse a legacy POS action `{ type: "ADD_PRODUCT", ... }` with a compact card
  if (typeof candidate.type === "string" && /^[A-Z0-9_]+$/.test(candidate.type.trim())) {
    return false;
  }
  const rawOptions = Array.isArray(candidate.options)
    ? candidate.options
    : Array.isArray(candidate.choices)
      ? candidate.choices
      : null;
  if (!rawOptions || rawOptions.length < 2) return false;
  return Boolean(
    typeof candidate.title === "string" ||
      typeof candidate.question === "string" ||
      typeof candidate.subtitle === "string" ||
      typeof candidate.kicker === "string" ||
      typeof candidate.sendTemplate === "string" ||
      typeof candidate.confirmLabel === "string"
  );
}

/**
 * Returns true if an object looks like an A2UI v0.9 (or compact card shorthand) envelope.
 */
export function isA2uiEnvelope(candidate: unknown): boolean {
  if (!isPlainRecord(candidate)) return false;
  for (const key of A2UI_ENVELOPE_KEYS) {
    if (key in candidate && isPlainRecord(candidate[key])) {
      return true;
    }
  }
  return isCompactA2uiCard(candidate);
}

/**
 * Checks whether a raw JSON string/snippet represents A2UI wire content rather than a legacy POS action.
 */
export function looksLikeA2uiJsonText(text: string): boolean {
  const s = String(text || "");
  if (
    /"(?:createSurface|updateComponents|updateDataModel|deleteSurface|surfaceUpdate|beginRendering|dataModelUpdate)"\s*:/i.test(
      s
    )
  ) {
    return true;
  }
  // Compact AI-authored card shorthand (must contain options/choices AND a card key)
  if (
    /"(?:options|choices)"\s*:\s*\[/i.test(s) &&
    /"(?:sendTemplate|confirmLabel|kicker|customMode|title|question)"\s*:/i.test(s) &&
    !/"type"\s*:\s*"[A-Z_]+"/.test(s)
  ) {
    return true;
  }
  return false;
}

function tryParseJsonCandidate(raw: string): unknown | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const cleaned = trimmed.replace(/,\s*([}\]])/g, "$1");
    try {
      return JSON.parse(cleaned);
    } catch {
      return null;
    }
  }
}

/**
 * Parses an A2UI block body supporting:
 * - Compact declarative card object: `{ "title": "...", "options": [...], "sendTemplate": "..." }`
 * - JSON array of envelopes: `[ {...}, {...} ]`
 * - Single JSON object envelope: `{ "createSurface": ... }`
 * - JSONL (one JSON object per line, or multiple adjacent JSON objects)
 */
export function parseA2uiBlockBody(body: string): unknown[] {
  const trimmed = String(body || "").trim();
  if (!trimmed) return [];

  const direct = tryParseJsonCandidate(trimmed);
  if (Array.isArray(direct)) {
    return direct.filter(isA2uiEnvelope);
  }
  if (isA2uiEnvelope(direct)) {
    return [direct];
  }

  // Try JSONL line-by-line first
  const lineResults: unknown[] = [];
  const lines = trimmed.split(/\r?\n/);
  for (const line of lines) {
    const cleanLine = line.trim();
    if (!cleanLine || !cleanLine.startsWith("{")) continue;
    const parsedLine = tryParseJsonCandidate(cleanLine);
    if (isA2uiEnvelope(parsedLine)) {
      lineResults.push(parsedLine);
    }
  }
  if (lineResults.length > 0) {
    return lineResults;
  }

  // Balanced-brace scanner for multi-line adjacent JSON objects
  const scanned: unknown[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let startIdx = -1;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;

    if (ch === "{") {
      if (depth === 0) startIdx = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && startIdx >= 0) {
        const chunk = trimmed.slice(startIdx, i + 1);
        const parsedObj = tryParseJsonCandidate(chunk);
        if (isA2uiEnvelope(parsedObj)) {
          scanned.push(parsedObj);
        }
        startIdx = -1;
      }
    }
  }

  return scanned;
}

function normalizeDynamicString(
  val: unknown,
  fallback: string = ""
): string | { path: string } | Record<string, unknown> {
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (isPlainRecord(val)) {
    if (typeof val.path === "string" && val.path.trim()) {
      return { path: normalizeDataPath(val.path) };
    }
    if (typeof val.literalString === "string") return val.literalString;
    if (typeof val.call === "string") return val;
  }
  return fallback;
}

function normalizeDynamicBoolean(
  val: unknown,
  fallback: boolean = false
): boolean | { path: string } | Record<string, unknown> {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    if (val.toLowerCase() === "true") return true;
    if (val.toLowerCase() === "false") return false;
  }
  if (isPlainRecord(val)) {
    if (typeof val.path === "string" && val.path.trim()) {
      return { path: normalizeDataPath(val.path) };
    }
    if (typeof val.literalBoolean === "boolean") return val.literalBoolean;
    if (typeof val.call === "string") return val;
  }
  return fallback;
}

function normalizeDynamicNumber(
  val: unknown,
  fallback: number = 0
): number | { path: string } | Record<string, unknown> {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() && Number.isFinite(Number(val))) {
    return Number(val);
  }
  if (isPlainRecord(val)) {
    if (typeof val.path === "string" && val.path.trim()) {
      return { path: normalizeDataPath(val.path) };
    }
    if (typeof val.literalNumber === "number" && Number.isFinite(val.literalNumber)) {
      return val.literalNumber;
    }
    if (typeof val.call === "string") return val;
  }
  return fallback;
}

function normalizeDynamicStringList(
  val: unknown
): string[] | { path: string } | Record<string, unknown> {
  if (Array.isArray(val)) {
    return val.map((item) => String(item ?? "")).filter(Boolean);
  }
  if (typeof val === "string" && val.trim()) {
    return [val.trim()];
  }
  if (isPlainRecord(val)) {
    if (typeof val.path === "string" && val.path.trim()) {
      return { path: normalizeDataPath(val.path) };
    }
    if (Array.isArray(val.literalArray)) {
      return val.literalArray.map((item) => String(item ?? "")).filter(Boolean);
    }
    if (typeof val.call === "string") return val;
  }
  return [];
}

function normalizeDataPath(rawPath: string): string {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) return "/";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function normalizeActionSpec(rawAction: unknown, fallbackName: string): Record<string, unknown> {
  if (typeof rawAction === "string" && rawAction.trim()) {
    return { event: { name: rawAction.trim() } };
  }
  if (isPlainRecord(rawAction)) {
    if (isPlainRecord(rawAction.event) && typeof rawAction.event.name === "string") {
      const ev: Record<string, unknown> = { name: rawAction.event.name.trim() || fallbackName };
      if (isPlainRecord(rawAction.event.context)) {
        ev.context = normalizeActionContext(rawAction.event.context);
      }
      return { event: ev };
    }
    if (isPlainRecord(rawAction.functionCall) && typeof rawAction.functionCall.call === "string") {
      return { functionCall: rawAction.functionCall };
    }
    if (typeof rawAction.name === "string" && rawAction.name.trim()) {
      const ev: Record<string, unknown> = { name: rawAction.name.trim() };
      if (isPlainRecord(rawAction.context)) {
        ev.context = normalizeActionContext(rawAction.context);
      } else if (Array.isArray(rawAction.context)) {
        const ctxObj: Record<string, unknown> = {};
        for (const item of rawAction.context) {
          if (isPlainRecord(item) && typeof item.key === "string") {
            ctxObj[item.key] = item.value;
          }
        }
        ev.context = normalizeActionContext(ctxObj);
      }
      return { event: ev };
    }
  }
  return { event: { name: fallbackName } };
}

function normalizeActionContext(
  rawCtx: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawCtx)) {
    if (isPlainRecord(v) && typeof v.path === "string") {
      out[k] = { path: normalizeDataPath(v.path) };
    } else if (isPlainRecord(v) && "literalString" in v) {
      out[k] = String(v.literalString ?? "");
    } else if (isPlainRecord(v) && "literalNumber" in v) {
      out[k] = Number(v.literalNumber ?? 0);
    } else if (isPlainRecord(v) && "literalBoolean" in v) {
      out[k] = Boolean(v.literalBoolean);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function normalizeChildrenProp(rawChildren: unknown): string[] | { componentId: string; path: string } {
  if (Array.isArray(rawChildren)) {
    return rawChildren.map((c) => String(c ?? "").trim()).filter(Boolean);
  }
  if (isPlainRecord(rawChildren)) {
    if (Array.isArray(rawChildren.explicitList)) {
      return rawChildren.explicitList.map((c) => String(c ?? "").trim()).filter(Boolean);
    }
    if (typeof rawChildren.componentId === "string" && typeof rawChildren.path === "string") {
      return {
        componentId: rawChildren.componentId.trim(),
        path: normalizeDataPath(rawChildren.path),
      };
    }
    if (isPlainRecord(rawChildren.template)) {
      const compId = String(rawChildren.template.componentId || "").trim();
      const dataPath = String(
        rawChildren.template.dataBinding || rawChildren.template.path || ""
      ).trim();
      if (compId && dataPath) {
        return { componentId: compId, path: normalizeDataPath(dataPath) };
      }
    }
  }
  return [];
}

function normalizeJustify(val: unknown): string | undefined {
  const s = String(val || "").trim();
  const map: Record<string, string> = {
    start: "start",
    center: "center",
    end: "end",
    spaceBetween: "spaceBetween",
    "space-between": "spaceBetween",
    between: "spaceBetween",
    spaceAround: "spaceAround",
    "space-around": "spaceAround",
    spaceEvenly: "spaceEvenly",
    "space-evenly": "spaceEvenly",
    stretch: "stretch",
  };
  return map[s];
}

function normalizeAlign(val: unknown): string | undefined {
  const s = String(val || "").trim();
  const map: Record<string, string> = {
    start: "start",
    center: "center",
    end: "end",
    stretch: "stretch",
  };
  return map[s];
}

export interface QuickPickOptionSpec {
  label: string;
  value: string;
  hint?: string;
}

export interface QuickPickCardSpec {
  surfaceId?: string;
  kicker?: string;
  title: string;
  subtitle?: string;
  options: QuickPickOptionSpec[];
  defaultValue?: string;
  confirmLabel?: string;
  actionName?: string;
  sendTemplate?: string;
  customMode?: "text" | "number" | "currency" | "units";
  customPlaceholder?: string;
  extraContext?: Record<string, unknown>;
}

const CANONICAL_PRODUCT_CATEGORIES: ReadonlyArray<{
  label: "Fresh" | "Frozen" | "Cold Drinks";
  value: "fresh" | "frozen" | "cold drinks";
}> = [
  { label: "Fresh", value: "fresh" },
  { label: "Frozen", value: "frozen" },
  { label: "Cold Drinks", value: "cold drinks" },
];

function matchCanonicalProductCategory(
  raw: unknown
): "fresh" | "frozen" | "cold drinks" | null {
  const cleaned = String(raw ?? "")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!cleaned) return null;
  if (/^fresh(?:\s+(?:items?|food|foods|section|category|products?))?$/.test(cleaned)) {
    return "fresh";
  }
  if (/^frozen(?:\s+(?:items?|food|foods|section|category|products?))?$/.test(cleaned)) {
    return "frozen";
  }
  if (
    /^(?:cold\s*drinks?|cold\s*beverages?|beverages?|soft\s*drinks?|drinks?)(?:\s+(?:section|category|items?))?$/.test(
      cleaned
    )
  ) {
    return "cold drinks";
  }
  return null;
}

function isCustomQuickPickOption(opt: { label?: unknown; value?: unknown }): boolean {
  const v = String(opt.value ?? "").trim().toLowerCase();
  const l = String(opt.label ?? "").trim().toLowerCase();
  return v === "custom" || l === "custom" || l.startsWith("custom ");
}

function isProductCategoryPickerOptions(
  opts: ReadonlyArray<{ label?: unknown; value?: unknown }>,
  contextHint: string = ""
): boolean {
  if (!Array.isArray(opts) || opts.length === 0) return false;
  const ctxLower = String(contextHint || "").toLowerCase();
  if (/\b(?:expense|borrow|due|udhar|udhaar|other\s*costs?)\b/.test(ctxLower)) {
    return false;
  }

  const nonCustom = opts.filter((o) => !isCustomQuickPickOption(o));
  if (nonCustom.length === 0) return false;

  const matchedKeys: Array<"fresh" | "frozen" | "cold drinks"> = [];
  for (const o of nonCustom) {
    const key =
      matchCanonicalProductCategory(o.value) || matchCanonicalProductCategory(o.label);
    if (!key) return false;
    matchedKeys.push(key);
  }

  // 2+ distinct/valid product category entries (e.g. ["Frozen", "Fresh", "Custom"] or ["Fresh", "Cold Drinks"])
  if (matchedKeys.length >= 2) return true;
  // Single product category option paired with explicit category context (e.g. ["Fresh", "Custom"] titled "Choose category")
  return matchedKeys.length === 1 && /\b(?:category|section)\b/.test(ctxLower);
}

function isRedundantOptionHint(label: unknown, hint: unknown): boolean {
  if (typeof hint !== "string" || !hint.trim()) return true;
  const l = String(label ?? "").trim().toLowerCase();
  const h = hint.trim().toLowerCase();
  if (!l) return false;
  return h === l || h === `${l} item` || h === `${l} items` || h === `${l} section` || h === `${l} category`;
}

function canonicalizeProductCategoryOptions(): QuickPickOptionSpec[] {
  return CANONICAL_PRODUCT_CATEGORIES.map((cat) => ({
    label: cat.label,
    value: cat.value,
  }));
}

function capQuickPickOptions(
  opts: QuickPickOptionSpec[],
  maxCount: number = 3
): QuickPickOptionSpec[] {
  if (opts.length <= maxCount) return opts;
  const customIdx = opts.findIndex((o) => isCustomQuickPickOption(o));
  if (customIdx >= maxCount) {
    return [...opts.slice(0, maxCount - 1), opts[customIdx]];
  }
  return opts.slice(0, maxCount);
}

/**
 * Compiles a clean, minimal QuickPickCardSpec into 100% spec-valid Google A2UI v0.9 envelopes.
 */
export function buildQuickPickA2uiCard(spec: QuickPickCardSpec): A2uiEnvelope[] {
  const surfaceId = String(spec.surfaceId || "buzz_quick_pick").trim() || "buzz_quick_pick";
  const isProdCategory = isProductCategoryPickerOptions(
    spec.options,
    `${spec.kicker || ""} ${spec.title || ""} ${spec.subtitle || ""} ${spec.actionName || ""} ${spec.sendTemplate || ""}`
  );
  const capped = isProdCategory
    ? canonicalizeProductCategoryOptions()
    : capQuickPickOptions(spec.options, 3);
  if (capped.length === 0) return [];

  const normalizedDefault = isProdCategory
    ? matchCanonicalProductCategory(spec.defaultValue) || "fresh"
    : spec.defaultValue;
  const effectiveCustomMode = isProdCategory ? undefined : spec.customMode;
  const effectiveCustomPlaceholder = isProdCategory ? undefined : spec.customPlaceholder;

  const firstDefault =
    normalizedDefault && capped.some((o) => o.value === normalizedDefault)
      ? normalizedDefault
      : capped[0].value;

  const pickerComp: Record<string, unknown> = {
    id: "picker",
    component: "ChoicePicker",
    variant: "mutuallyExclusive",
    options: capped.map((o) => ({
      label: o.label,
      value: o.value,
      ...(o.hint ? { hint: o.hint } : {}),
    })),
    value: { path: "/choice" },
    ...(effectiveCustomMode ? { customMode: effectiveCustomMode } : {}),
    ...(effectiveCustomPlaceholder ? { customPlaceholder: effectiveCustomPlaceholder } : {}),
  };

  const actionContext: Record<string, unknown> = {
    sendAsMessage: true,
    choice: { path: "/choice" },
    ...(spec.sendTemplate ? { sendTemplate: spec.sendTemplate } : {}),
    ...(effectiveCustomMode ? { customMode: effectiveCustomMode } : {}),
    ...(spec.extraContext || {}),
  };

  return [
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      createSurface: {
        surfaceId,
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateComponents: {
        surfaceId,
        components: [
          {
            id: "root",
            component: "Card",
            ...(spec.kicker ? { kicker: spec.kicker } : {}),
            title: spec.title,
            ...(spec.subtitle ? { subtitle: spec.subtitle } : {}),
            child: "col",
          },
          {
            id: "col",
            component: "Column",
            children: ["picker", "confirm"],
          },
          pickerComp,
          {
            id: "confirm_txt",
            component: "Text",
            text: spec.confirmLabel?.trim() || "Confirm",
          },
          {
            id: "confirm",
            component: "Button",
            child: "confirm_txt",
            variant: "primary",
            fullWidth: true,
            action: {
              event: {
                name: spec.actionName?.trim() || "pick_option",
                context: actionContext,
              },
            },
          },
        ],
      },
    },
    {
      version: BUZZ_A2UI_PROTOCOL_VERSION,
      updateDataModel: {
        surfaceId,
        value: { choice: [firstDefault] },
      },
    },
  ];
}

function compileCompactA2uiCardToEnvelopes(
  rawCard: Record<string, unknown>,
  fallbackSurfaceId: string
): A2uiEnvelope[] {
  const rawOptions = Array.isArray(rawCard.options)
    ? rawCard.options
    : Array.isArray(rawCard.choices)
      ? rawCard.choices
      : [];

  const options: QuickPickOptionSpec[] = rawOptions
    .map((opt): QuickPickOptionSpec | null => {
      if (typeof opt === "string" && opt.trim()) {
        const clean = opt.trim();
        const isCustom = clean.toLowerCase() === "custom";
        return { label: isCustom ? "Custom" : clean, value: isCustom ? "custom" : clean };
      }
      if (isPlainRecord(opt)) {
        const label = String(opt.label ?? opt.title ?? opt.name ?? opt.value ?? "").trim();
        const rawVal = String(opt.value ?? opt.id ?? label).trim();
        if (!label && !rawVal) return null;
        const isCustom =
          rawVal.toLowerCase() === "custom" || label.toLowerCase() === "custom";
        const rawHint =
          typeof opt.hint === "string" && opt.hint.trim()
            ? opt.hint.trim().slice(0, 36)
            : typeof opt.description === "string" && opt.description.trim()
              ? opt.description.trim().slice(0, 36)
              : undefined;
        const resolvedLabel = isCustom ? "Custom" : label || rawVal;
        const hint =
          rawHint && !isRedundantOptionHint(resolvedLabel, rawHint) ? rawHint : undefined;
        return {
          label: resolvedLabel,
          value: isCustom ? "custom" : rawVal || label,
          ...(hint ? { hint } : {}),
        };
      }
      return null;
    })
    .filter((x): x is QuickPickOptionSpec => Boolean(x));

  if (options.length === 0) return [];

  const title = String(rawCard.title ?? rawCard.question ?? "Choose an option").trim();
  const subtitle =
    typeof rawCard.subtitle === "string" && rawCard.subtitle.trim()
      ? rawCard.subtitle.trim()
      : typeof rawCard.question === "string" &&
          typeof rawCard.title === "string" &&
          rawCard.question.trim() !== rawCard.title.trim()
        ? rawCard.question.trim()
        : undefined;
  const kicker =
    typeof rawCard.kicker === "string" && rawCard.kicker.trim()
      ? rawCard.kicker.trim().toUpperCase().slice(0, 28)
      : undefined;
  const confirmLabel =
    typeof rawCard.confirmLabel === "string" && rawCard.confirmLabel.trim()
      ? rawCard.confirmLabel.trim().slice(0, 24)
      : "Confirm";
  const sendTemplate =
    typeof rawCard.sendTemplate === "string" && rawCard.sendTemplate.trim()
      ? rawCard.sendTemplate.trim()
      : typeof rawCard.messageTemplate === "string" && rawCard.messageTemplate.trim()
        ? rawCard.messageTemplate.trim()
        : undefined;
  const rawMode = String(rawCard.customMode ?? rawCard.inputType ?? "").trim().toLowerCase();
  const customMode =
    rawMode === "currency" || rawMode === "price"
      ? "currency"
      : rawMode === "units" || rawMode === "stock"
        ? "units"
        : rawMode === "number" || rawMode === "numeric"
          ? "number"
          : rawMode === "text"
            ? "text"
            : undefined;
  const customPlaceholder =
    typeof rawCard.customPlaceholder === "string" && rawCard.customPlaceholder.trim()
      ? rawCard.customPlaceholder.trim()
      : undefined;
  const actionName =
    typeof rawCard.actionName === "string" && rawCard.actionName.trim()
      ? rawCard.actionName.trim()
      : "pick_option";
  const defaultValue =
    typeof rawCard.defaultValue === "string" && rawCard.defaultValue.trim()
      ? rawCard.defaultValue.trim()
      : undefined;

  return buildQuickPickA2uiCard({
    surfaceId: String(rawCard.surfaceId || fallbackSurfaceId).trim() || fallbackSurfaceId,
    kicker,
    title,
    subtitle,
    options,
    defaultValue,
    confirmLabel,
    actionName,
    sendTemplate,
    customMode,
    customPlaceholder,
    extraContext: isPlainRecord(rawCard.context) ? rawCard.context : undefined,
  });
}

/**
 * Normalizes any mix of strict A2UI v0.9 messages and compact AI card shorthand into
 * 100% schema-valid v0.9 A2UI wire envelopes safe for `@a2ui/web_core`'s `MessageProcessor`.
 */
export function normalizeA2uiEnvelopes(
  rawEnvelopes: readonly unknown[],
  fallbackSurfaceId: string = "buzz_surface",
  existingSurfaceIds: ReadonlySet<string> = new Set<string>()
): A2uiEnvelope[] {
  if (!Array.isArray(rawEnvelopes) || rawEnvelopes.length === 0) return [];

  // Expand any compact AI-authored card shorthand objects into standard v0.9 envelopes first
  const expandedInputs: unknown[] = [];
  for (const item of rawEnvelopes) {
    if (isCompactA2uiCard(item)) {
      expandedInputs.push(...compileCompactA2uiCardToEnvelopes(item, fallbackSurfaceId));
    } else {
      expandedInputs.push(item);
    }
  }

  const normalized: A2uiEnvelope[] = [];
  const createdSurfaces = new Set<string>();
  const acceptedSurfaces: string[] = Array.from(existingSurfaceIds);
  const customRootAliasBySurface = new Map<string, string>();
  const productCategoryDataPathsBySurface = new Map<string, Set<string>>();
  const selfHealedPickersBySurface = new Map<string, Array<{ path: string; defaultValue: string }>>();
  let syntheticCounter = 0;
  const nextId = (prefix: string) => `__buzz_${prefix}_${++syntheticCounter}`;

  const acceptSurfaceId = (candidateId: string): string | null => {
    const clean = String(candidateId || fallbackSurfaceId).trim() || fallbackSurfaceId;
    if (existingSurfaceIds.has(clean)) return clean;
    if (acceptedSurfaces.includes(clean)) {
      return clean;
    }
    if (acceptedSurfaces.length < MAX_A2UI_SURFACES_PER_MESSAGE) {
      acceptedSurfaces.push(clean);
      return clean;
    }
    return null;
  };

  const ensureSurfaceCreated = (surfaceId: string) => {
    if (!createdSurfaces.has(surfaceId)) {
      createdSurfaces.add(surfaceId);
      if (existingSurfaceIds.has(surfaceId)) return;
      normalized.push({
        version: BUZZ_A2UI_PROTOCOL_VERSION,
        createSurface: {
          surfaceId,
          catalogId: BUZZ_A2UI_CATALOG_ID,
        },
      });
    }
  };

  for (const rawItem of expandedInputs) {
    if (!isPlainRecord(rawItem)) continue;

    // 1. createSurface (or v0.8 beginRendering shorthand)
    const rawCreate = isPlainRecord(rawItem.createSurface)
      ? rawItem.createSurface
      : isPlainRecord(rawItem.beginRendering)
        ? rawItem.beginRendering
        : null;

    if (rawCreate) {
      const surfaceId = acceptSurfaceId(String(rawCreate.surfaceId || fallbackSurfaceId));
      if (!surfaceId) continue;
      if (typeof rawCreate.root === "string" && rawCreate.root.trim() && rawCreate.root.trim() !== "root") {
        customRootAliasBySurface.set(surfaceId, rawCreate.root.trim());
      }
      if (!createdSurfaces.has(surfaceId)) {
        createdSurfaces.add(surfaceId);
        if (!existingSurfaceIds.has(surfaceId)) {
          const createMsg: A2uiCreateSurfaceMessage = {
            version: BUZZ_A2UI_PROTOCOL_VERSION,
            createSurface: {
              surfaceId,
              catalogId: BUZZ_A2UI_CATALOG_ID,
              ...(isPlainRecord(rawCreate.theme) ? { theme: rawCreate.theme } : {}),
              ...(typeof rawCreate.sendDataModel === "boolean"
                ? { sendDataModel: rawCreate.sendDataModel }
                : {}),
            },
          };
          normalized.push(createMsg);
        }
      }
      continue;
    }

    // 2. deleteSurface
    if (isPlainRecord(rawItem.deleteSurface)) {
      const surfaceId = acceptSurfaceId(String(rawItem.deleteSurface.surfaceId || fallbackSurfaceId));
      if (!surfaceId) continue;
      normalized.push({
        version: BUZZ_A2UI_PROTOCOL_VERSION,
        deleteSurface: { surfaceId },
      });
      continue;
    }

    // 3. updateDataModel (or v0.8 dataModelUpdate shorthand)
    const rawDataUpdate = isPlainRecord(rawItem.updateDataModel)
      ? rawItem.updateDataModel
      : isPlainRecord(rawItem.dataModelUpdate)
        ? rawItem.dataModelUpdate
        : null;

    if (rawDataUpdate) {
      const surfaceId = acceptSurfaceId(String(rawDataUpdate.surfaceId || fallbackSurfaceId));
      if (!surfaceId) continue;
      ensureSurfaceCreated(surfaceId);

      const pathVal =
        typeof rawDataUpdate.path === "string" && rawDataUpdate.path.trim()
          ? normalizeDataPath(rawDataUpdate.path)
          : undefined;

      let valueVal: unknown = rawDataUpdate.value;
      if (valueVal === undefined && isPlainRecord(rawDataUpdate.data)) {
        valueVal = rawDataUpdate.data;
      }

      normalized.push({
        version: BUZZ_A2UI_PROTOCOL_VERSION,
        updateDataModel: {
          surfaceId,
          ...(pathVal ? { path: pathVal } : {}),
          ...(valueVal !== undefined ? { value: valueVal } : {}),
        },
      });
      continue;
    }

    // 4. updateComponents (or v0.8 surfaceUpdate shorthand)
    const rawUpdate = isPlainRecord(rawItem.updateComponents)
      ? rawItem.updateComponents
      : isPlainRecord(rawItem.surfaceUpdate)
        ? rawItem.surfaceUpdate
        : null;

    if (rawUpdate && Array.isArray(rawUpdate.components)) {
      const surfaceId = acceptSurfaceId(String(rawUpdate.surfaceId || fallbackSurfaceId));
      if (!surfaceId) continue;
      ensureSurfaceCreated(surfaceId);

      const rawComponents = rawUpdate.components.filter(isPlainRecord);
      if (rawComponents.length === 0) continue;

      const rootAlias = customRootAliasBySurface.get(surfaceId);
      const hasExplicitRoot = rawComponents.some((c) => String(c.id || "").trim() === "root");
      const firstId = String(rawComponents[0]?.id || "").trim();
      const targetToRenameToRoot = !hasExplicitRoot
        ? rootAlias && rawComponents.some((c) => String(c.id || "").trim() === rootAlias)
          ? rootAlias
          : firstId || ""
        : "";

      const remapId = (id: string): string => {
        const clean = String(id || "").trim();
        if (targetToRenameToRoot && clean === targetToRenameToRoot) {
          return "root";
        }
        return clean;
      };

      const outComponents: Array<Record<string, unknown>> = [];

      for (const rawComp of rawComponents) {
        const origId = String(rawComp.id || "").trim();
        if (!origId) continue;
        const id = remapId(origId);

        // Support both v0.9 flat `{ id, component: "Text", text: "..." }`
        // and shorthand `{ id, type: "Text", ... }` or v0.8 `{ id, component: { Text: { ... } } }`
        let compType = "";
        let propsSrc: Record<string, unknown> = rawComp;

        if (typeof rawComp.component === "string") {
          compType = rawComp.component.trim();
        } else if (isPlainRecord(rawComp.component)) {
          const entries = Object.entries(rawComp.component);
          if (entries.length > 0 && isPlainRecord(entries[0][1])) {
            compType = entries[0][0].trim();
            propsSrc = entries[0][1];
          }
        } else if (typeof rawComp.type === "string") {
          compType = rawComp.type.trim();
        }

        if (!compType) continue;

        const weight =
          typeof propsSrc.weight === "number" && Number.isFinite(propsSrc.weight)
            ? propsSrc.weight
            : undefined;
        const commonWeight = weight !== undefined ? { weight } : {};

        switch (compType) {
          case "Text":
          case "Heading": {
            const rawVariant = String(propsSrc.variant || propsSrc.usageHint || "").trim();
            const allowedTextVariants = new Set([
              "h1",
              "h2",
              "h3",
              "h4",
              "h5",
              "caption",
              "body",
            ]);
            let variant = allowedTextVariants.has(rawVariant) ? rawVariant : undefined;
            if (!variant && compType === "Heading") {
              const level = Number(propsSrc.level);
              variant =
                level >= 1 && level <= 5 ? (`h${level}` as string) : "h3";
            }
            outComponents.push({
              id,
              component: "Text",
              text: normalizeDynamicString(
                propsSrc.text ?? propsSrc.content ?? propsSrc.label ?? ""
              ),
              ...(variant ? { variant } : {}),
              ...commonWeight,
            });
            break;
          }

          case "Badge": {
            const rawTone = String(propsSrc.tone || propsSrc.variant || "neutral")
              .trim()
              .toLowerCase();
            const allowedTones = new Set(["neutral", "indigo", "emerald", "blue", "amber", "rose"]);
            const tone = allowedTones.has(rawTone) ? rawTone : "neutral";
            outComponents.push({
              id,
              component: "Badge",
              text: normalizeDynamicString(propsSrc.text ?? propsSrc.label ?? ""),
              tone,
              ...commonWeight,
            });
            break;
          }

          case "MetricRow": {
            const rawTone = String(propsSrc.tone || "").trim().toLowerCase();
            const allowedTones = new Set(["neutral", "indigo", "emerald", "blue", "amber", "rose"]);
            const tone = allowedTones.has(rawTone) ? rawTone : undefined;
            const rowComp: Record<string, unknown> = {
              id,
              component: "MetricRow",
              label: normalizeDynamicString(propsSrc.label ?? propsSrc.title ?? ""),
              value: normalizeDynamicString(propsSrc.value ?? propsSrc.text ?? ""),
              ...commonWeight,
            };
            if (propsSrc.previousValue !== undefined) {
              rowComp.previousValue = normalizeDynamicString(propsSrc.previousValue);
            }
            if (propsSrc.delta !== undefined) {
              rowComp.delta = normalizeDynamicString(propsSrc.delta);
            }
            if (tone) {
              rowComp.tone = tone;
            }
            if (typeof propsSrc.striped === "boolean") {
              rowComp.striped = propsSrc.striped;
            }
            outComponents.push(rowComp);
            break;
          }

          case "Card": {
            let childId = typeof propsSrc.child === "string" ? remapId(propsSrc.child) : "";
            if (!childId && Array.isArray(propsSrc.children) && propsSrc.children.length > 0) {
              const mappedChildren = propsSrc.children
                .map((c) => remapId(String(c || "")))
                .filter(Boolean);
              if (mappedChildren.length === 1) {
                childId = mappedChildren[0];
              } else if (mappedChildren.length > 1) {
                const colId = nextId("card_col");
                outComponents.push({
                  id: colId,
                  component: "Column",
                  children: mappedChildren,
                });
                childId = colId;
              }
            }
            if (!childId) {
              const fallbackTextId = nextId("card_empty");
              outComponents.push({
                id: fallbackTextId,
                component: "Text",
                text: normalizeDynamicString(propsSrc.text ?? propsSrc.title ?? ""),
              });
              childId = fallbackTextId;
            }
            const rawTone = String(propsSrc.tone || "").trim().toLowerCase();
            const allowedCardTones = new Set(["indigo", "emerald", "blue", "amber", "rose"]);
            const cardComp: Record<string, unknown> = {
              id,
              component: "Card",
              child: childId,
              ...commonWeight,
            };
            if (propsSrc.kicker !== undefined) {
              cardComp.kicker = normalizeDynamicString(propsSrc.kicker);
            }
            if (propsSrc.title !== undefined) {
              cardComp.title = normalizeDynamicString(propsSrc.title);
            }
            if (propsSrc.subtitle !== undefined) {
              cardComp.subtitle = normalizeDynamicString(propsSrc.subtitle);
            }
            if (propsSrc.icon !== undefined) {
              cardComp.icon = normalizeDynamicString(propsSrc.icon);
            }
            if (propsSrc.status !== undefined) {
              cardComp.status = normalizeDynamicString(propsSrc.status);
            }
            if (allowedCardTones.has(rawTone)) {
              cardComp.tone = rawTone;
            }
            outComponents.push(cardComp);
            break;
          }

          case "Column":
          case "Row": {
            const rawCh = normalizeChildrenProp(propsSrc.children);
            const children = Array.isArray(rawCh)
              ? rawCh.map(remapId)
              : { componentId: remapId(rawCh.componentId), path: rawCh.path };
            const justify = normalizeJustify(propsSrc.justify ?? propsSrc.distribution);
            const align = normalizeAlign(propsSrc.align ?? propsSrc.alignment);
            outComponents.push({
              id,
              component: compType,
              children,
              ...(justify ? { justify } : {}),
              ...(align ? { align } : {}),
              ...commonWeight,
            });
            break;
          }

          case "List": {
            const rawCh = normalizeChildrenProp(propsSrc.children);
            const children = Array.isArray(rawCh)
              ? rawCh.map(remapId)
              : { componentId: remapId(rawCh.componentId), path: rawCh.path };
            const direction =
              propsSrc.direction === "horizontal" ? "horizontal" : "vertical";
            const align = normalizeAlign(propsSrc.align ?? propsSrc.alignment);
            const listStyle =
              propsSrc.listStyle === "ordered" ||
              propsSrc.listStyle === "unordered" ||
              propsSrc.listStyle === "none"
                ? propsSrc.listStyle
                : undefined;
            outComponents.push({
              id,
              component: "List",
              children,
              direction,
              ...(align ? { align } : {}),
              ...(listStyle ? { listStyle } : {}),
              ...commonWeight,
            });
            break;
          }

          case "Divider": {
            const axis = propsSrc.axis === "vertical" ? "vertical" : "horizontal";
            outComponents.push({
              id,
              component: "Divider",
              axis,
              ...commonWeight,
            });
            break;
          }

          case "Button": {
            let childId = typeof propsSrc.child === "string" ? remapId(propsSrc.child) : "";
            if (!childId) {
              const textId = nextId("btn_txt");
              outComponents.push({
                id: textId,
                component: "Text",
                text: normalizeDynamicString(
                  propsSrc.label ?? propsSrc.text ?? propsSrc.title ?? "Continue"
                ),
              });
              childId = textId;
            }
            const rawVariant = String(propsSrc.variant || "").trim().toLowerCase();
            const variant =
              rawVariant === "primary" || propsSrc.primary === true
                ? "primary"
                : rawVariant === "borderless" || rawVariant === "ghost" || rawVariant === "text"
                  ? "borderless"
                  : "default";

            const rawBtnTone = String(propsSrc.tone || "").trim().toLowerCase();
            const allowedBtnTones = new Set(["indigo", "emerald", "blue", "amber", "rose"]);
            outComponents.push({
              id,
              component: "Button",
              child: childId,
              variant,
              action: normalizeActionSpec(propsSrc.action ?? propsSrc.onClick, `action_${id}`),
              ...(allowedBtnTones.has(rawBtnTone) ? { tone: rawBtnTone } : {}),
              ...(typeof propsSrc.fullWidth === "boolean" ? { fullWidth: propsSrc.fullWidth } : {}),
              ...commonWeight,
            });
            break;
          }

          case "TextField":
          case "NumberField": {
            const rawVariant = String(
              propsSrc.variant ?? propsSrc.textFieldType ?? ""
            ).trim();
            const allowedTfVariants = new Set([
              "longText",
              "number",
              "shortText",
              "obscured",
            ]);
            const variant =
              compType === "NumberField"
                ? "number"
                : allowedTfVariants.has(rawVariant)
                  ? rawVariant
                  : "shortText";

            const rawValue =
              propsSrc.value ??
              propsSrc.text ??
              (typeof propsSrc.bind === "string"
                ? { path: normalizeDataPath(propsSrc.bind) }
                : undefined);

            const tfObj: Record<string, unknown> = {
              id,
              component: "TextField",
              label: normalizeDynamicString(propsSrc.label ?? propsSrc.placeholder ?? "Value"),
              variant,
              ...commonWeight,
            };
            if (rawValue !== undefined) {
              tfObj.value = normalizeDynamicString(rawValue, "");
            }
            if (typeof propsSrc.validationRegexp === "string") {
              tfObj.validationRegexp = propsSrc.validationRegexp;
            }
            outComponents.push(tfObj);
            break;
          }

          case "CheckBox":
          case "Checkbox": {
            const rawValue =
              propsSrc.value ??
              (typeof propsSrc.bind === "string"
                ? { path: normalizeDataPath(propsSrc.bind) }
                : false);
            outComponents.push({
              id,
              component: "CheckBox",
              label: normalizeDynamicString(propsSrc.label ?? ""),
              value: normalizeDynamicBoolean(rawValue, false),
              ...commonWeight,
            });
            break;
          }

          case "ChoicePicker":
          case "Select":
          case "MultipleChoice": {
            const rawOptions = Array.isArray(propsSrc.options) ? propsSrc.options : [];
            const mappedOptions = rawOptions
              .map((opt) => {
                if (typeof opt === "string") {
                  return { label: opt, value: opt };
                }
                if (isPlainRecord(opt)) {
                  const val = String(opt.value ?? opt.id ?? opt.label ?? "").trim();
                  if (!val) return null;
                  const hint =
                    typeof opt.hint === "string" && opt.hint.trim()
                      ? opt.hint.trim().slice(0, 36)
                      : typeof opt.description === "string" && opt.description.trim()
                        ? opt.description.trim().slice(0, 36)
                        : undefined;
                  return {
                    label: normalizeDynamicString(opt.label ?? val, val),
                    value: val,
                    ...(hint ? { hint } : {}),
                  };
                }
                return null;
              })
              .filter(Boolean) as Array<{ label: unknown; value: string; hint?: string }>;

            const pickerContextHint = `${String(propsSrc.label ?? "")} ${id}`;
            const isProdCategoryPicker = isProductCategoryPickerOptions(
              mappedOptions,
              pickerContextHint
            );

            // Enforce exact 3-option order (Fresh, Frozen, Cold Drinks) with NO Custom option strictly on
            // product category pickers; for all other pickers support up to MAX_A2UI_CHOICE_OPTIONS (40).
            let options: Array<{ label: unknown; value: string; hint?: string }> = mappedOptions;
            if (isProdCategoryPicker) {
              options = canonicalizeProductCategoryOptions();
            } else {
              const cleanedOpts = mappedOptions.map((o) =>
                o.hint && isRedundantOptionHint(o.label, o.hint)
                  ? { label: o.label, value: o.value }
                  : o
              );
              if (cleanedOpts.length > MAX_A2UI_CHOICE_OPTIONS) {
                const customIdx = cleanedOpts.findIndex((o) => isCustomQuickPickOption(o));
                options =
                  customIdx >= MAX_A2UI_CHOICE_OPTIONS
                    ? [...cleanedOpts.slice(0, MAX_A2UI_CHOICE_OPTIONS - 1), cleanedOpts[customIdx]]
                    : cleanedOpts.slice(0, MAX_A2UI_CHOICE_OPTIONS);
              } else {
                options = cleanedOpts;
              }
            }

            const rawValue =
              propsSrc.value ??
              propsSrc.selections ??
              (typeof propsSrc.bind === "string"
                ? { path: normalizeDataPath(propsSrc.bind) }
                : []);
            const normalizedVal = normalizeDynamicStringList(rawValue);

            if (isProdCategoryPicker && isPlainRecord(normalizedVal) && typeof normalizedVal.path === "string") {
              if (!productCategoryDataPathsBySurface.has(surfaceId)) {
                productCategoryDataPathsBySurface.set(surfaceId, new Set());
              }
              productCategoryDataPathsBySurface.get(surfaceId)!.add(normalizedVal.path);
            }

            const rawVariant = String(propsSrc.variant || "").trim();
            const variant =
              compType === "Select" || rawVariant === "mutuallyExclusive" || rawVariant === "single"
                ? "mutuallyExclusive"
                : "multipleSelection";

            const displayStyle =
              propsSrc.displayStyle === "chips" || compType === "Select" ? "chips" : "checkbox";

            const allowedCustomModes = new Set(["text", "number", "currency", "units"]);
            const rawCustomMode = String(propsSrc.customMode || "").trim().toLowerCase();
            const customMode =
              !isProdCategoryPicker && allowedCustomModes.has(rawCustomMode)
                ? rawCustomMode
                : undefined;

            const autoFilterable =
              typeof propsSrc.filterable === "boolean"
                ? propsSrc.filterable
                : options.length > 6;

            const pickerObj: Record<string, unknown> = {
              id,
              component: "ChoicePicker",
              options,
              value:
                isProdCategoryPicker && Array.isArray(normalizedVal)
                  ? [
                      matchCanonicalProductCategory(normalizedVal[0]) || "fresh",
                    ]
                  : normalizedVal,
              variant,
              displayStyle,
              ...(customMode ? { customMode } : {}),
              ...(!isProdCategoryPicker &&
              typeof propsSrc.customPlaceholder === "string" &&
              propsSrc.customPlaceholder.trim()
                ? { customPlaceholder: propsSrc.customPlaceholder.trim() }
                : {}),
              ...(autoFilterable ? { filterable: true } : {}),
              ...commonWeight,
            };
            if (propsSrc.label !== undefined) {
              pickerObj.label = normalizeDynamicString(propsSrc.label);
            }
            outComponents.push(pickerObj);
            break;
          }

          case "Slider": {
            const rawValue =
              propsSrc.value ??
              (typeof propsSrc.bind === "string"
                ? { path: normalizeDataPath(propsSrc.bind) }
                : 0);
            const min =
              typeof propsSrc.min === "number" && Number.isFinite(propsSrc.min)
                ? propsSrc.min
                : 0;
            const max =
              typeof propsSrc.max === "number" && Number.isFinite(propsSrc.max)
                ? propsSrc.max
                : Math.max(100, min + 10);
            const sliderObj: Record<string, unknown> = {
              id,
              component: "Slider",
              min,
              max,
              value: normalizeDynamicNumber(rawValue, min),
              ...commonWeight,
            };
            if (propsSrc.label !== undefined) {
              sliderObj.label = normalizeDynamicString(propsSrc.label);
            }
            outComponents.push(sliderObj);
            break;
          }

          case "DateTimeInput": {
            const rawValue =
              propsSrc.value ??
              (typeof propsSrc.bind === "string"
                ? { path: normalizeDataPath(propsSrc.bind) }
                : "");
            const dtObj: Record<string, unknown> = {
              id,
              component: "DateTimeInput",
              value: normalizeDynamicString(rawValue, ""),
              enableDate: propsSrc.enableDate !== false,
              enableTime: Boolean(propsSrc.enableTime),
              ...commonWeight,
            };
            if (propsSrc.label !== undefined) {
              dtObj.label = normalizeDynamicString(propsSrc.label);
            }
            outComponents.push(dtObj);
            break;
          }

          case "Tabs": {
            const rawTabs = Array.isArray(propsSrc.tabs)
              ? propsSrc.tabs
              : Array.isArray(propsSrc.tabItems)
                ? propsSrc.tabItems
                : [];
            const tabs = rawTabs
              .filter(isPlainRecord)
              .map((t) => ({
                title: normalizeDynamicString(t.title ?? t.label ?? "Tab"),
                child: remapId(String(t.child || "")),
              }))
              .filter((t) => Boolean(t.child));
            if (tabs.length > 0) {
              outComponents.push({
                id,
                component: "Tabs",
                tabs,
                ...commonWeight,
              });
            }
            break;
          }

          case "Modal":
          case "Dialog": {
            let triggerId =
              typeof propsSrc.trigger === "string"
                ? remapId(propsSrc.trigger)
                : typeof propsSrc.entryPointChild === "string"
                  ? remapId(propsSrc.entryPointChild)
                  : "";
            let contentId =
              typeof propsSrc.content === "string"
                ? remapId(propsSrc.content)
                : typeof propsSrc.contentChild === "string"
                  ? remapId(propsSrc.contentChild)
                  : "";

            if (!triggerId) {
              const btnTxtId = nextId("modal_trig_txt");
              triggerId = nextId("modal_trig_btn");
              outComponents.push({
                id: btnTxtId,
                component: "Text",
                text: normalizeDynamicString(
                  propsSrc.triggerLabel ?? propsSrc.title ?? "Open Details"
                ),
              });
              outComponents.push({
                id: triggerId,
                component: "Button",
                child: btnTxtId,
                variant: "primary",
                action: { event: { name: "open_modal" } },
              });
            }
            if (contentId) {
              const rawModalSize = String(propsSrc.size || "").trim().toLowerCase();
              const modalSize =
                rawModalSize === "sm" || rawModalSize === "md" || rawModalSize === "lg"
                  ? rawModalSize
                  : undefined;
              outComponents.push({
                id,
                component: "Modal",
                trigger: triggerId,
                content: contentId,
                ...(propsSrc.title !== undefined
                  ? { title: normalizeDynamicString(propsSrc.title) }
                  : {}),
                ...(modalSize ? { size: modalSize } : {}),
                ...commonWeight,
              });
            }
            break;
          }

          case "Grid":
          case "StatGrid":
          case "KpiGrid": {
            const rawCh = normalizeChildrenProp(propsSrc.children);
            const children = Array.isArray(rawCh)
              ? rawCh.map(remapId)
              : { componentId: remapId(rawCh.componentId), path: rawCh.path };
            const rawCols = propsSrc.columns ?? propsSrc.cols;
            let columns: number | "auto" = 2;
            if (rawCols === "auto") {
              columns = "auto";
            } else {
              const n = Number(rawCols);
              if (Number.isFinite(n) && n >= 1 && n <= 4) {
                columns = Math.round(n);
              }
            }
            const rawGap = String(propsSrc.gap || "md").trim().toLowerCase();
            const gap = rawGap === "sm" || rawGap === "lg" ? rawGap : "md";
            outComponents.push({
              id,
              component: "Grid",
              columns,
              gap,
              children,
              ...commonWeight,
            });
            break;
          }

          case "KpiCard":
          case "StatCard":
          case "MetricCard":
          case "KPI": {
            const rawTone = String(propsSrc.tone || "").trim().toLowerCase();
            const allowedKpiTones = new Set(["neutral", "indigo", "emerald", "blue", "amber", "rose"]);
            const rawTrend = String(propsSrc.trend || "").trim().toLowerCase();
            const trend =
              rawTrend === "up" || rawTrend === "down" || rawTrend === "flat"
                ? rawTrend
                : undefined;
            const kpiObj: Record<string, unknown> = {
              id,
              component: "KpiCard",
              label: normalizeDynamicString(propsSrc.label ?? propsSrc.title ?? ""),
              value: normalizeDynamicString(propsSrc.value ?? propsSrc.metric ?? ""),
              ...commonWeight,
            };
            if (propsSrc.delta !== undefined) {
              kpiObj.delta = normalizeDynamicString(propsSrc.delta);
            }
            if (propsSrc.subtitle !== undefined || propsSrc.caption !== undefined) {
              kpiObj.subtitle = normalizeDynamicString(propsSrc.subtitle ?? propsSrc.caption);
            }
            if (propsSrc.icon !== undefined) {
              kpiObj.icon = normalizeDynamicString(propsSrc.icon);
            }
            if (allowedKpiTones.has(rawTone)) {
              kpiObj.tone = rawTone;
            }
            if (trend) {
              kpiObj.trend = trend;
            }
            outComponents.push(kpiObj);
            break;
          }

          case "ProgressBar":
          case "Progress": {
            const rawTone = String(propsSrc.tone || "indigo").trim().toLowerCase();
            const allowedProgTones = new Set(["neutral", "indigo", "emerald", "blue", "amber", "rose"]);
            const max =
              typeof propsSrc.max === "number" && Number.isFinite(propsSrc.max) && propsSrc.max > 0
                ? propsSrc.max
                : 100;
            const rawVal =
              propsSrc.value ??
              (typeof propsSrc.bind === "string"
                ? { path: normalizeDataPath(propsSrc.bind) }
                : 0);
            const progObj: Record<string, unknown> = {
              id,
              component: "ProgressBar",
              value: normalizeDynamicNumber(rawVal, 0),
              max,
              tone: allowedProgTones.has(rawTone) ? rawTone : "indigo",
              ...(typeof propsSrc.showPercent === "boolean"
                ? { showPercent: propsSrc.showPercent }
                : { showPercent: true }),
              ...commonWeight,
            };
            if (propsSrc.label !== undefined || propsSrc.title !== undefined) {
              progObj.label = normalizeDynamicString(propsSrc.label ?? propsSrc.title);
            }
            if (propsSrc.valueLabel !== undefined) {
              progObj.valueLabel = normalizeDynamicString(propsSrc.valueLabel);
            }
            outComponents.push(progObj);
            break;
          }

          case "Alert":
          case "Callout":
          case "Banner": {
            const rawTone = String(propsSrc.tone || propsSrc.severity || propsSrc.variant || "info")
              .trim()
              .toLowerCase();
            const toneMap: Record<string, string> = {
              info: "blue",
              blue: "blue",
              indigo: "indigo",
              success: "emerald",
              emerald: "emerald",
              warning: "amber",
              warn: "amber",
              amber: "amber",
              error: "rose",
              danger: "rose",
              critical: "rose",
              rose: "rose",
              neutral: "neutral",
            };
            const alertObj: Record<string, unknown> = {
              id,
              component: "Alert",
              message: normalizeDynamicString(
                propsSrc.message ?? propsSrc.text ?? propsSrc.description ?? ""
              ),
              tone: toneMap[rawTone] || "blue",
              ...commonWeight,
            };
            if (propsSrc.title !== undefined) {
              alertObj.title = normalizeDynamicString(propsSrc.title);
            }
            if (propsSrc.icon !== undefined) {
              alertObj.icon = normalizeDynamicString(propsSrc.icon);
            }
            outComponents.push(alertObj);
            break;
          }

          case "Accordion":
          case "Collapsible":
          case "Disclosure": {
            const rawItems = Array.isArray(propsSrc.items)
              ? propsSrc.items
              : Array.isArray(propsSrc.sections)
                ? propsSrc.sections
                : propsSrc.child
                  ? [
                      {
                        title: propsSrc.title ?? propsSrc.label ?? "Details",
                        subtitle: propsSrc.subtitle,
                        badge: propsSrc.badge,
                        child: propsSrc.child,
                        defaultOpen: propsSrc.defaultOpen,
                      },
                    ]
                  : [];

            const items = rawItems
              .filter(isPlainRecord)
              .slice(0, 12)
              .map((item) => {
                const childId = remapId(String(item.child || ""));
                if (!childId) return null;
                return {
                  title: normalizeDynamicString(item.title ?? item.label ?? "Section"),
                  ...(item.subtitle !== undefined
                    ? { subtitle: normalizeDynamicString(item.subtitle) }
                    : {}),
                  ...(item.badge !== undefined
                    ? { badge: normalizeDynamicString(item.badge) }
                    : {}),
                  child: childId,
                  ...(typeof item.defaultOpen === "boolean"
                    ? { defaultOpen: item.defaultOpen }
                    : {}),
                };
              })
              .filter(Boolean);

            if (items.length > 0) {
              outComponents.push({
                id,
                component: "Accordion",
                items,
                ...(typeof propsSrc.allowMultiple === "boolean"
                  ? { allowMultiple: propsSrc.allowMultiple }
                  : {}),
                ...commonWeight,
              });
            }
            break;
          }

          case "Table":
          case "DataTable": {
            const rawCols = Array.isArray(propsSrc.columns) ? propsSrc.columns : [];
            const allowedAligns = new Set(["left", "center", "right"]);
            const allowedFormats = new Set(["text", "currency", "number", "percent", "badge"]);
            const columns = rawCols
              .slice(0, 8)
              .map((col, idx) => {
                if (typeof col === "string") {
                  return { key: col, label: col, align: "left", format: "text" };
                }
                if (isPlainRecord(col)) {
                  const key = String(col.key ?? col.field ?? col.id ?? `col_${idx}`).trim();
                  if (!key) return null;
                  const label = String(col.label ?? col.header ?? col.title ?? key).trim();
                  const align = allowedAligns.has(String(col.align || "").toLowerCase())
                    ? String(col.align).toLowerCase()
                    : "left";
                  const format = allowedFormats.has(String(col.format || "").toLowerCase())
                    ? String(col.format).toLowerCase()
                    : "text";
                  return { key, label, align, format };
                }
                return null;
              })
              .filter(Boolean) as Array<{ key: string; label: string; align: string; format: string }>;

            const rawRows = Array.isArray(propsSrc.rows)
              ? propsSrc.rows
              : Array.isArray(propsSrc.data)
                ? propsSrc.data
                : [];
            const rows = rawRows
              .slice(0, MAX_A2UI_TABLE_ROWS)
              .map((row) => {
                if (isPlainRecord(row)) {
                  const cleanRow: Record<string, string | number | boolean> = {};
                  for (const [k, v] of Object.entries(row)) {
                    if (
                      typeof v === "string" ||
                      typeof v === "number" ||
                      typeof v === "boolean"
                    ) {
                      cleanRow[k] = v;
                    } else if (v !== null && v !== undefined) {
                      cleanRow[k] = String(v);
                    }
                  }
                  return cleanRow;
                }
                if (Array.isArray(row) && columns.length > 0) {
                  const cleanRow: Record<string, string | number | boolean> = {};
                  columns.forEach((col, i) => {
                    const val = row[i];
                    cleanRow[col.key] =
                      typeof val === "number" || typeof val === "boolean"
                        ? val
                        : String(val ?? "");
                  });
                  return cleanRow;
                }
                return null;
              })
              .filter(Boolean) as Array<Record<string, string | number | boolean>>;

            const inferredColumns =
              columns.length > 0
                ? columns
                : rows.length > 0
                  ? Object.keys(rows[0])
                      .slice(0, 6)
                      .map((k) => ({
                        key: k,
                        label: k.charAt(0).toUpperCase() + k.slice(1),
                        align: typeof rows[0][k] === "number" ? "right" : "left",
                        format: "text",
                      }))
                  : [];

            if (inferredColumns.length > 0) {
              outComponents.push({
                id,
                component: "Table",
                columns: inferredColumns,
                rows,
                ...(propsSrc.title !== undefined
                  ? { title: normalizeDynamicString(propsSrc.title) }
                  : {}),
                sortable: propsSrc.sortable !== false,
                searchable:
                  typeof propsSrc.searchable === "boolean"
                    ? propsSrc.searchable
                    : rows.length > 6,
                ...(propsSrc.emptyText !== undefined
                  ? { emptyText: normalizeDynamicString(propsSrc.emptyText) }
                  : {}),
                ...commonWeight,
              });
            }
            break;
          }

          case "Chart":
          case "BarChart":
          case "LineChart":
          case "AreaChart":
          case "PieChart":
          case "DonutChart": {
            const aliasTypeMap: Record<string, string> = {
              BarChart: "bar",
              LineChart: "line",
              AreaChart: "area",
              PieChart: "pie",
              DonutChart: "donut",
            };
            const rawChartType = String(
              propsSrc.chartType ?? propsSrc.variant ?? propsSrc.kind ?? aliasTypeMap[compType] ?? "bar"
            )
              .trim()
              .toLowerCase();
            const allowedChartTypes = new Set(["bar", "line", "area", "pie", "donut"]);
            const chartType = allowedChartTypes.has(rawChartType) ? rawChartType : "bar";

            const rawData = Array.isArray(propsSrc.data)
              ? propsSrc.data
              : Array.isArray(propsSrc.points)
                ? propsSrc.points
                : [];
            const data = rawData
              .filter(isPlainRecord)
              .slice(0, MAX_A2UI_CHART_POINTS)
              .map((point) => {
                const cleanPt: Record<string, string | number> = {};
                for (const [k, v] of Object.entries(point)) {
                  if (typeof v === "number" && Number.isFinite(v)) {
                    cleanPt[k] = v;
                  } else if (typeof v === "string") {
                    const numeric = Number(v.replace(/[₹,%\s]/g, ""));
                    if (
                      k !== "name" &&
                      k !== "label" &&
                      k !== "category" &&
                      k !== "date" &&
                      k !== "day" &&
                      k !== "month" &&
                      k !== "x" &&
                      v.trim() !== "" &&
                      Number.isFinite(numeric) &&
                      /^[₹\s+-]*\d+(?:[.,]\d+)*\s*%?$/.test(v.trim())
                    ) {
                      cleanPt[k] = numeric;
                    } else {
                      cleanPt[k] = v;
                    }
                  }
                }
                return cleanPt;
              });

            const samplePoint = data[0] || {};
            const xKey =
              typeof propsSrc.xKey === "string" && propsSrc.xKey.trim()
                ? propsSrc.xKey.trim()
                : typeof propsSrc.labelKey === "string" && propsSrc.labelKey.trim()
                  ? propsSrc.labelKey.trim()
                  : Object.keys(samplePoint).find((k) => typeof samplePoint[k] === "string") ||
                    "label";

            const allowedSeriesTones = new Set(["indigo", "emerald", "blue", "amber", "rose", "violet"]);
            const rawSeries = Array.isArray(propsSrc.series) ? propsSrc.series : [];
            let series = rawSeries
              .slice(0, 5)
              .map((s) => {
                if (typeof s === "string" && s.trim()) {
                  return { key: s.trim(), label: s.trim() };
                }
                if (isPlainRecord(s)) {
                  const key = String(s.key ?? s.dataKey ?? s.valueKey ?? "").trim();
                  if (!key) return null;
                  const label = String(s.label ?? s.name ?? key).trim();
                  const tone = allowedSeriesTones.has(String(s.tone || "").toLowerCase())
                    ? String(s.tone).toLowerCase()
                    : undefined;
                  return { key, label, ...(tone ? { tone } : {}) };
                }
                return null;
              })
              .filter(Boolean) as Array<{ key: string; label: string; tone?: string }>;

            if (series.length === 0) {
              const valueKey =
                typeof propsSrc.yKey === "string" && propsSrc.yKey.trim()
                  ? propsSrc.yKey.trim()
                  : typeof propsSrc.valueKey === "string" && propsSrc.valueKey.trim()
                    ? propsSrc.valueKey.trim()
                    : Object.keys(samplePoint).find(
                        (k) => k !== xKey && typeof samplePoint[k] === "number"
                      ) || "value";
              series = [{ key: valueKey, label: valueKey.charAt(0).toUpperCase() + valueKey.slice(1) }];
            }

            const rawHeight = Number(propsSrc.height);
            const height =
              Number.isFinite(rawHeight) && rawHeight >= 160 && rawHeight <= 360
                ? Math.round(rawHeight)
                : 220;

            outComponents.push({
              id,
              component: "Chart",
              chartType,
              data,
              xKey,
              series,
              height,
              ...(propsSrc.title !== undefined
                ? { title: normalizeDynamicString(propsSrc.title) }
                : {}),
              ...(propsSrc.subtitle !== undefined
                ? { subtitle: normalizeDynamicString(propsSrc.subtitle) }
                : {}),
              ...(typeof propsSrc.valuePrefix === "string"
                ? { valuePrefix: propsSrc.valuePrefix.slice(0, 8) }
                : {}),
              ...(typeof propsSrc.valueSuffix === "string"
                ? { valueSuffix: propsSrc.valueSuffix.slice(0, 12) }
                : {}),
              showLegend:
                typeof propsSrc.showLegend === "boolean"
                  ? propsSrc.showLegend
                  : chartType === "pie" || chartType === "donut" || series.length > 1,
              showGrid: propsSrc.showGrid !== false,
              ...(propsSrc.emptyText !== undefined
                ? { emptyText: normalizeDynamicString(propsSrc.emptyText) }
                : {}),
              ...commonWeight,
            });
            break;
          }

          case "Icon": {
            const rawName = propsSrc.name;
            let iconName: unknown = "info";
            if (typeof rawName === "string" && KNOWN_BASIC_ICONS.has(rawName.trim())) {
              iconName = rawName.trim();
            } else if (isPlainRecord(rawName) && typeof rawName.path === "string") {
              iconName = { path: normalizeDataPath(rawName.path) };
            }
            outComponents.push({
              id,
              component: "Icon",
              name: iconName,
              ...commonWeight,
            });
            break;
          }

          case "Image": {
            const rawUrl = normalizeDynamicString(propsSrc.url ?? propsSrc.src ?? "");
            let url: unknown = rawUrl;
            if (typeof rawUrl === "string") {
              const trimmedUrl = rawUrl.trim();
              const lowerUrl = trimmedUrl.toLowerCase();
              const isSafeProtocol =
                lowerUrl.startsWith("https://") ||
                lowerUrl.startsWith("http://") ||
                lowerUrl.startsWith("/") ||
                lowerUrl.startsWith("data:image/");
              url = isSafeProtocol ? trimmedUrl : "";
            }
            const allowedFits = new Set(["contain", "cover", "fill", "none", "scaleDown"]);
            const allowedVariants = new Set([
              "icon",
              "avatar",
              "smallFeature",
              "mediumFeature",
              "largeFeature",
              "header",
            ]);
            const fit = allowedFits.has(String(propsSrc.fit || ""))
              ? String(propsSrc.fit)
              : "cover";
            const variant = allowedVariants.has(String(propsSrc.variant || ""))
              ? String(propsSrc.variant)
              : "mediumFeature";
            outComponents.push({
              id,
              component: "Image",
              url,
              fit,
              variant,
              ...(propsSrc.description !== undefined
                ? { description: normalizeDynamicString(propsSrc.description) }
                : {}),
              ...commonWeight,
            });
            break;
          }

          default: {
            // Gracefully downgrade any unknown custom widget with text/label into a Text node
            if (propsSrc.text !== undefined || propsSrc.label !== undefined) {
              outComponents.push({
                id,
                component: "Text",
                text: normalizeDynamicString(propsSrc.text ?? propsSrc.label ?? ""),
                ...commonWeight,
              });
            }
            break;
          }
        }
      }

      // Enforce sensible component count, cycle-free graph, and max nesting depth limits
      if (outComponents.length > 0) {
        const cappedComponents = outComponents.slice(0, MAX_A2UI_COMPONENTS_PER_SURFACE);
        const byId = new Map<string, Record<string, unknown>>();
        for (const comp of cappedComponents) {
          byId.set(String(comp.id), comp);
        }

        const pruneGraph = (nodeId: string, depth: number, ancestors: Set<string>): boolean => {
          if (!nodeId || depth > MAX_A2UI_NESTING_DEPTH || ancestors.has(nodeId)) {
            return false;
          }
          const comp = byId.get(nodeId);
          if (!comp) return false;

          const nextAncestors = new Set(ancestors);
          nextAncestors.add(nodeId);

          if (typeof comp.child === "string") {
            if (!pruneGraph(comp.child, depth + 1, nextAncestors)) {
              delete comp.child;
            }
          }
          if (Array.isArray(comp.children)) {
            comp.children = comp.children.filter(
              (cid) => typeof cid === "string" && pruneGraph(cid, depth + 1, nextAncestors)
            );
          }
          if (Array.isArray(comp.tabs)) {
            comp.tabs = comp.tabs.filter(
              (t: any) =>
                isPlainRecord(t) &&
                typeof t.child === "string" &&
                pruneGraph(t.child, depth + 1, nextAncestors)
            );
          }
          if (Array.isArray(comp.items) && comp.component === "Accordion") {
            comp.items = comp.items.filter(
              (it: any) =>
                isPlainRecord(it) &&
                typeof it.child === "string" &&
                pruneGraph(it.child, depth + 1, nextAncestors)
            );
          }
          if (comp.component === "Modal") {
            if (
              typeof comp.trigger === "string" &&
              !pruneGraph(comp.trigger, depth + 1, nextAncestors)
            ) {
              delete comp.trigger;
            }
            if (
              typeof comp.content === "string" &&
              !pruneGraph(comp.content, depth + 1, nextAncestors)
            ) {
              delete comp.content;
            }
          }
          return true;
        };

        if (byId.has("root")) {
          pruneGraph("root", 0, new Set());
        }

        // Self-heal interactive A2UI Cards that contain ChoicePicker / TextField / Slider / DateTimeInput
        // but omitted a reachable Button (or placed the Button outside Column.children).
        const rootComp = byId.get("root");
        if (rootComp && rootComp.component === "Card") {
          const reachableIds = new Set<string>();
          const collectReachable = (nodeId: string, depth: number) => {
            if (!nodeId || depth > MAX_A2UI_NESTING_DEPTH || reachableIds.has(nodeId)) return;
            const c = byId.get(nodeId);
            if (!c) return;
            reachableIds.add(nodeId);
            if (typeof c.child === "string") collectReachable(c.child, depth + 1);
            if (Array.isArray(c.children)) {
              for (const cid of c.children) {
                if (typeof cid === "string") collectReachable(cid, depth + 1);
              }
            }
            if (Array.isArray(c.tabs)) {
              for (const t of c.tabs as Array<Record<string, unknown>>) {
                if (isPlainRecord(t) && typeof t.child === "string") {
                  collectReachable(t.child, depth + 1);
                }
              }
            }
            if (Array.isArray(c.items) && c.component === "Accordion") {
              for (const it of c.items as Array<Record<string, unknown>>) {
                if (isPlainRecord(it) && typeof it.child === "string") {
                  collectReachable(it.child, depth + 1);
                }
              }
            }
            if (c.component === "Modal") {
              if (typeof c.trigger === "string") collectReachable(c.trigger, depth + 1);
              if (typeof c.content === "string") collectReachable(c.content, depth + 1);
            }
          };
          collectReachable("root", 0);

          const interactiveInputTypes = new Set([
            "ChoicePicker",
            "TextField",
            "Slider",
            "DateTimeInput",
            "CheckBox",
          ]);
          const reachableComps = Array.from(reachableIds)
            .map((cid) => byId.get(cid)!)
            .filter(Boolean);
          const reachableButtons = reachableComps.filter((c) => c.component === "Button");
          const reachableInputs = reachableComps.filter((c) =>
            interactiveInputTypes.has(String(c.component || ""))
          );

          if (reachableInputs.length > 0 && reachableButtons.length === 0) {
            const orphanBtn = cappedComponents.find(
              (c) => c.component === "Button" && !reachableIds.has(String(c.id))
            );
            let btnIdToAttach = orphanBtn ? String(orphanBtn.id) : "";

            if (!btnIdToAttach) {
              const firstPicker = reachableInputs.find((c) => c.component === "ChoicePicker");
              const firstPickerOpts = Array.isArray(firstPicker?.options)
                ? (firstPicker!.options as Array<{ label?: unknown; value?: unknown }>)
                : [];
              const pickerLabelHint = `${String(rootComp.kicker || "")} ${String(rootComp.title || "")} ${String(rootComp.subtitle || "")} ${String(firstPicker?.label || "")}`;
              const isProdCategory = isProductCategoryPickerOptions(firstPickerOpts, pickerLabelHint);

              let inferredProductName = "";
              const cardText = `${String(rootComp.title || "")}\n${String(rootComp.subtitle || "")}`;
              const nameMatch =
                cardText.match(/\b(?:category|price|stock|section|details)\s+(?:for|of)\s+["']?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F .&'-]{1,36}?)["']?(?=[?!.,\r\n]|$)/i) ||
                cardText.match(/\bshould\s+["']?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F .&'-]{1,36}?)["']?\s+(?:go|be|start|cost)\b/i);
              if (nameMatch?.[1]) {
                inferredProductName = nameMatch[1].trim();
              }

              const actionContext: Record<string, unknown> = {
                sendAsMessage: true,
              };
              if (inferredProductName) {
                actionContext.productName = inferredProductName;
              }

              for (const inp of reachableInputs) {
                const val = inp.value;
                if (isPlainRecord(val) && typeof val.path === "string" && val.path.trim()) {
                  const cleanPath = normalizeDataPath(val.path);
                  const seg = cleanPath.replace(/^\/+/, "").split("/").pop() || "choice";
                  const key = isProdCategory && inp === firstPicker ? "category" : seg;
                  if (!(key in actionContext)) {
                    actionContext[key] = { path: cleanPath };
                  }
                  if (
                    inp.component === "ChoicePicker" &&
                    inp.variant === "mutuallyExclusive" &&
                    Array.isArray(inp.options)
                  ) {
                    const firstValidOpt = (inp.options as Array<{ value?: unknown; label?: unknown }>).find(
                      (o) => {
                        const v = String(o?.value ?? "").trim().toLowerCase();
                        return v && v !== "custom";
                      }
                    );
                    if (firstValidOpt?.value !== undefined) {
                      const existing = selfHealedPickersBySurface.get(surfaceId) || [];
                      existing.push({ path: cleanPath, defaultValue: String(firstValidOpt.value) });
                      selfHealedPickersBySurface.set(surfaceId, existing);
                    }
                  }
                } else if (inp.component === "ChoicePicker" && Array.isArray(val) && val.length > 0) {
                  actionContext[isProdCategory ? "category" : "choice"] = val;
                }
              }

              const pickerCustomMode = String(firstPicker?.customMode || "").toLowerCase();
              const actionName = isProdCategory
                ? "choose_category"
                : pickerCustomMode === "currency"
                  ? "choose_price"
                  : pickerCustomMode === "units"
                    ? "choose_stock"
                    : "pick_option";

              const btnTextId = nextId("auto_confirm_txt");
              const autoBtnId = nextId("auto_confirm_btn");
              cappedComponents.push(
                {
                  id: btnTextId,
                  component: "Text",
                  text: "Confirm",
                },
                {
                  id: autoBtnId,
                  component: "Button",
                  child: btnTextId,
                  variant: "primary",
                  fullWidth: true,
                  action: {
                    event: {
                      name: actionName,
                      context: actionContext,
                    },
                  },
                }
              );
              btnIdToAttach = autoBtnId;
            }

            if (btnIdToAttach) {
              const cardChildId = typeof rootComp.child === "string" ? rootComp.child : "";
              const cardChildComp = cardChildId ? byId.get(cardChildId) : undefined;
              if (
                cardChildComp &&
                cardChildComp.component === "Column" &&
                Array.isArray(cardChildComp.children)
              ) {
                if (!cardChildComp.children.includes(btnIdToAttach)) {
                  cardChildComp.children = [...cardChildComp.children, btnIdToAttach];
                }
              } else if (cardChildId) {
                const wrapColId = nextId("auto_col");
                cappedComponents.push({
                  id: wrapColId,
                  component: "Column",
                  children: [cardChildId, btnIdToAttach],
                });
                rootComp.child = wrapColId;
              }
            }
          }
        }

        normalized.push({
          version: BUZZ_A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId,
            components: cappedComponents,
          },
        });
      }
    }
  }

  if (selfHealedPickersBySurface.size > 0) {
    for (const [sId, picks] of selfHealedPickersBySurface.entries()) {
      const hasSurfaceDataModel = normalized.some(
        (env) => "updateDataModel" in env && env.updateDataModel.surfaceId === sId
      );
      if (!hasSurfaceDataModel) {
        for (const pick of picks) {
          normalized.push({
            version: BUZZ_A2UI_PROTOCOL_VERSION,
            updateDataModel: {
              surfaceId: sId,
              path: pick.path,
              value: [pick.defaultValue],
            },
          });
        }
      }
    }
  }

  if (productCategoryDataPathsBySurface.size > 0) {
    const canonicalizeCategorySelection = (val: unknown): string[] => {
      const first = Array.isArray(val) ? val[0] : val;
      return [matchCanonicalProductCategory(first) || "fresh"];
    };
    const updateNestedPath = (obj: Record<string, unknown>, segments: string[]): void => {
      if (segments.length === 0) return;
      const [head, ...rest] = segments;
      if (!(head in obj)) return;
      if (rest.length === 0) {
        obj[head] = canonicalizeCategorySelection(obj[head]);
        return;
      }
      if (isPlainRecord(obj[head])) {
        updateNestedPath(obj[head] as Record<string, unknown>, rest);
      }
    };

    for (const env of normalized) {
      if (!("updateDataModel" in env)) continue;
      const paths = productCategoryDataPathsBySurface.get(env.updateDataModel.surfaceId);
      if (!paths || paths.size === 0) continue;

      for (const boundPath of paths) {
        if (env.updateDataModel.path === boundPath) {
          env.updateDataModel.value = canonicalizeCategorySelection(env.updateDataModel.value);
        } else if (!env.updateDataModel.path && isPlainRecord(env.updateDataModel.value)) {
          const segments = boundPath.replace(/^\/+/, "").split("/").filter(Boolean);
          updateNestedPath(env.updateDataModel.value as Record<string, unknown>, segments);
        }
      }
    }
  }

  // Enforce total serialized payload byte budget across all envelopes in a single message
  try {
    const totalSerialized = JSON.stringify(normalized);
    if (totalSerialized.length > MAX_A2UI_PAYLOAD_BYTES) {
      const bounded: A2uiEnvelope[] = [];
      let usedBytes = 2;
      for (const env of normalized) {
        const piece = JSON.stringify(env);
        if (usedBytes + piece.length + 1 > MAX_A2UI_PAYLOAD_BYTES) break;
        bounded.push(env);
        usedBytes += piece.length + 1;
      }
      return bounded;
    }
  } catch {
    return normalized;
  }

  return normalized;
}

/**
 * Extracts and strips all ```a2ui ... ``` (and fenced JSON blocks containing A2UI envelopes)
 * from raw assistant output text, returning clean display prose + normalized v0.9 A2UI envelopes.
 */
export function extractA2uiFromText(
  rawText: string,
  fallbackSurfaceId: string = "buzz_surface"
): {
  cleanText: string;
  a2uiMessages: A2uiEnvelope[];
  hasOpenA2uiFence: boolean;
} {
  let text = String(rawText || "");
  const rawCollected: unknown[] = [];
  let hasOpenA2uiFence = false;

  // 1. Completed fenced ```a2ui ... ``` or ```json / ``` blocks containing A2UI envelopes
  text = text.replace(
    /```([a-zA-Z0-9_-]*)\s*([\s\S]*?)```/gi,
    (fullMatch, lang: string, body: string) => {
      const lowerLang = String(lang || "").trim().toLowerCase();
      const isA2uiLang = lowerLang === "a2ui" || lowerLang === "a2ui-jsonl";
      if (!isA2uiLang && !looksLikeA2uiJsonText(body)) {
        return fullMatch;
      }
      const parsed = parseA2uiBlockBody(body);
      if (parsed.length > 0) {
        rawCollected.push(...parsed);
        return "";
      }
      // Always strip ```a2ui``` fences even if malformed so raw JSON never renders in chat
      return isA2uiLang ? "" : fullMatch;
    }
  );

  // 2. Trailing unclosed ```a2ui ... (during progressive streaming)
  const openFenceMatch = text.match(/```(?:a2ui|a2ui-jsonl)\b[\s\S]*$/i);
  if (openFenceMatch) {
    hasOpenA2uiFence = true;
    const inner = openFenceMatch[0].replace(/^```(?:a2ui|a2ui-jsonl)\s*/i, "");
    const partialEnvelopes = parseA2uiBlockBody(inner);
    if (partialEnvelopes.length > 0) {
      rawCollected.push(...partialEnvelopes);
    }
    text = text.slice(0, openFenceMatch.index);
  }

  // 3. Trailing unclosed ```json containing A2UI keywords mid-stream
  const openJsonA2uiMatch = text.match(
    /```(?:json)?\s*[\[{][\s\S]*?"(?:createSurface|updateComponents|updateDataModel|deleteSurface)"[\s\S]*$/i
  );
  if (openJsonA2uiMatch) {
    hasOpenA2uiFence = true;
    const inner = openJsonA2uiMatch[0].replace(/^```(?:json)?\s*/i, "");
    const partialEnvelopes = parseA2uiBlockBody(inner);
    if (partialEnvelopes.length > 0) {
      rawCollected.push(...partialEnvelopes);
    }
    text = text.slice(0, openJsonA2uiMatch.index);
  }

  // 4. Bare A2UI JSONL objects outside fences (rare LLM omission of fences)
  if (looksLikeA2uiJsonText(text)) {
    const lines = text.split(/\r?\n/);
    const keptLines: string[] = [];
    for (const line of lines) {
      const trimmedLine = line.trim();
      if (trimmedLine.startsWith("{") && looksLikeA2uiJsonText(trimmedLine)) {
        const parsedLine = parseA2uiBlockBody(trimmedLine);
        if (parsedLine.length > 0) {
          rawCollected.push(...parsedLine);
          continue;
        }
      }
      keptLines.push(line);
    }
    text = keptLines.join("\n");
  }

  const cleanText = text.replace(/\n{3,}/g, "\n\n").trim();
  const a2uiMessages =
    rawCollected.length > 0
      ? normalizeA2uiEnvelopes(rawCollected, fallbackSurfaceId)
      : [];

  return {
    cleanText,
    a2uiMessages,
    hasOpenA2uiFence,
  };
}

/**
 * Extracts the primary surfaceId from a list of A2UI envelopes (for message metadata).
 */
export function getPrimaryA2uiSurfaceId(messages: readonly unknown[] | undefined): string | undefined {
  if (!Array.isArray(messages)) return undefined;
  for (const item of messages) {
    if (!isPlainRecord(item)) continue;
    for (const key of ["createSurface", "updateComponents", "updateDataModel", "deleteSurface"] as const) {
      const sub = item[key];
      if (isPlainRecord(sub) && typeof sub.surfaceId === "string" && sub.surfaceId.trim()) {
        return sub.surfaceId.trim();
      }
    }
  }
  return undefined;
}

/**
 * Compacts and bounds A2UI envelopes so localStorage, SQLite, Firestore, and Cloudflare KV
 * stay fast, small, and serializable across devices.
 */
export function compactA2uiMessagesForPersistence(
  rawMessages: readonly unknown[] | undefined,
  maxBytes: number = MAX_A2UI_PAYLOAD_BYTES
): A2uiEnvelope[] | undefined {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) return undefined;
  const normalized = normalizeA2uiEnvelopes(rawMessages);
  if (normalized.length === 0) return undefined;

  const capped = normalized.slice(0, 24);
  try {
    const serialized = JSON.stringify(capped);
    if (serialized.length <= maxBytes) {
      return capped;
    }
    // Trim trailing data updates if unusually large
    const trimmed = capped.slice(0, 8);
    if (JSON.stringify(trimmed).length <= maxBytes) {
      return trimmed;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Returns true if the A2UI surface represents a rich analytical/informational interface
 * (e.g. dashboard, chart, KPI grid, table, alert, accordion, tabs) that should remain visible
 * in chat history instead of collapsing to "Skipped · ..." when the user asks a follow-up.
 */
export function isAnalyticalOrInformationalA2ui(
  rawMessages: readonly unknown[] | undefined
): boolean {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) return false;
  const analyticalTypes = new Set([
    "Chart",
    "Table",
    "KpiCard",
    "ProgressBar",
    "Alert",
    "Accordion",
    "Tabs",
    "Grid",
    "MetricRow",
  ]);
  const promptInputTypes = new Set(["ChoicePicker", "TextField", "Slider", "DateTimeInput"]);
  let hasAnalytical = false;
  let hasPromptInput = false;
  let hasChartOrTable = false;

  for (const env of rawMessages) {
    if (!isPlainRecord(env)) continue;
    const upd = isPlainRecord(env.updateComponents) ? env.updateComponents : null;
    if (!upd || !Array.isArray(upd.components)) continue;
    for (const comp of upd.components) {
      if (!isPlainRecord(comp)) continue;
      const type = String(comp.component || "");
      if (analyticalTypes.has(type)) hasAnalytical = true;
      if (type === "Chart" || type === "Table" || type === "KpiCard") {
        hasChartOrTable = true;
      }
      if (promptInputTypes.has(type)) hasPromptInput = true;
    }
  }

  // Keep charts/tables/KPI dashboards visible in chat history even if they also include filter controls;
  // keep pure informational surfaces visible; only collapse standalone unanswered clarification prompts.
  return hasChartOrTable || (hasAnalytical && !hasPromptInput);
}

/**
 * Extracts a short human-readable card title from normalized A2UI envelopes so older
 * unconfirmed cards can display a clean, compact collapsed summary instead of vanishing.
 */
export function getA2uiCardSummaryTitle(rawMessages: readonly unknown[] | undefined): string {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) return "";
  for (const env of rawMessages) {
    if (!isPlainRecord(env)) continue;
    const upd = isPlainRecord(env.updateComponents) ? env.updateComponents : null;
    if (upd && Array.isArray(upd.components)) {
      const card = upd.components.find(
        (c) => isPlainRecord(c) && (c.id === "root" || c.component === "Card")
      ) as Record<string, unknown> | undefined;
      if (card) {
        const title = typeof card.title === "string" ? card.title.trim() : "";
        if (title) return title;
        const kicker = typeof card.kicker === "string" ? card.kicker.trim() : "";
        if (kicker) return kicker;
      }
    }
  }
  return "";
}

/**
 * Generates a concise, natural lead-in sentence above an A2UI card whenever Gemini
 * emits an A2UI surface without leading conversational text.
 */
export function buildA2uiFallbackLeadIn(
  rawMessages: readonly unknown[] | undefined
): string {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) return "";
  const title = getA2uiCardSummaryTitle(rawMessages);
  const isAnalytical = isAnalyticalOrInformationalA2ui(rawMessages);

  if (isAnalytical) {
    return title
      ? `Here's your **${title}** overview:`
      : "Here's the requested store breakdown:";
  }

  if (title) {
    if (/^(select|choose|pick|enter|set|update|confirm|configure|add)\b/i.test(title)) {
      const lowerStart = title.charAt(0).toLowerCase() + title.slice(1);
      return `Please ${lowerStart} below:`;
    }
    return `Please choose an option for **${title}** below:`;
  }

  return "Please choose an option below:";
}

/**
 * Builds a clean, human-readable text summary from an A2UI surface so Listen (TTS)
 * and Copy buttons always have meaningful text even when a card was sent without prose.
 */
export function buildA2uiReadableSummary(
  rawMessages: readonly unknown[] | undefined,
  fallbackText?: string
): string {
  const base = String(fallbackText || "").trim();
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) return base;

  const lines: string[] = [];
  if (base) lines.push(base);

  for (const env of rawMessages) {
    if (!isPlainRecord(env)) continue;
    const upd = isPlainRecord(env.updateComponents) ? env.updateComponents : null;
    if (!upd || !Array.isArray(upd.components)) continue;
    for (const comp of upd.components) {
      if (!isPlainRecord(comp)) continue;
      const type = String(comp.component || "");
      if (type === "Card") {
        const title = typeof comp.title === "string" ? comp.title.trim() : "";
        const subtitle = typeof comp.subtitle === "string" ? comp.subtitle.trim() : "";
        if (title && !lines.includes(title)) lines.push(title);
        if (subtitle && !lines.includes(subtitle)) lines.push(subtitle);
      } else if (type === "KpiCard") {
        const label = typeof comp.label === "string" ? comp.label.trim() : "";
        const value = typeof comp.value === "string" ? comp.value.trim() : "";
        if (label && value) lines.push(`${label}: ${value}`);
      } else if (type === "MetricRow") {
        const label = typeof comp.label === "string" ? comp.label.trim() : "";
        const value = typeof comp.value === "string" ? comp.value.trim() : "";
        if (label && value) lines.push(`${label}: ${value}`);
      } else if (type === "Alert") {
        const message = typeof comp.message === "string" ? comp.message.trim() : "";
        if (message) lines.push(message);
      } else if (type === "ChoicePicker" && Array.isArray(comp.options)) {
        const optLabels = comp.options
          .filter((o): o is Record<string, unknown> => isPlainRecord(o))
          .map((o) => String(o.label || o.value || "").trim())
          .filter(Boolean);
        if (optLabels.length > 0) {
          lines.push(`Options: ${optLabels.join(", ")}`);
        }
      }
    }
  }

  return lines.join("\n").trim() || buildA2uiFallbackLeadIn(rawMessages);
}

function unwrapCustomToken(raw: unknown): { value: string; isEmptyCustom: boolean } {
  const unwrapped = Array.isArray(raw) ? raw[0] : raw;
  const s = String(unwrapped ?? "").trim();
  const lower = s.toLowerCase();
  if (lower === "custom" || lower === "custom:") {
    return { value: "", isEmptyCustom: true };
  }
  if (lower.startsWith("custom:")) {
    const inner = s.slice(7).trim();
    return inner ? { value: inner, isEmptyCustom: false } : { value: "", isEmptyCustom: true };
  }
  return { value: s, isEmptyCustom: false };
}

function parseFiniteNum(val: unknown): number {
  const unwrapped = Array.isArray(val) ? val[0] : val;
  if (typeof unwrapped === "number") return Number.isFinite(unwrapped) ? unwrapped : NaN;
  if (typeof unwrapped === "string") {
    const { value: customCleaned, isEmptyCustom } = unwrapCustomToken(unwrapped);
    if (isEmptyCustom) return NaN;
    const cleaned = customCleaned
      .replace(/[₹$€£,]/g, "")
      .replace(/\b(?:units?|pcs?|pieces?|qty|kg|g|ml|l)\b/gi, "")
      .trim();
    if (!cleaned) return NaN;
    const direct = Number(cleaned);
    if (Number.isFinite(direct)) return direct;
    const match = cleaned.match(/[+-]?\d+(?:\.\d+)?/);
    if (match) {
      const parsed = Number(match[0]);
      return Number.isFinite(parsed) ? parsed : NaN;
    }
  }
  return NaN;
}

function firstString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (Array.isArray(v) && v.length > 0 && typeof v[0] === "string" && v[0].trim()) {
      return v[0].trim();
    }
  }
  return "";
}

function firstNumber(obj: Record<string, unknown>, keys: string[]): number {
  for (const k of keys) {
    const n = parseFiniteNum(obj[k]);
    if (Number.isFinite(n)) return n;
  }
  return NaN;
}

const LOCAL_UI_DISMISS_NAMES = new Set([
  "dismiss",
  "close",
  "close_modal",
  "close_dialog",
  "cancel",
  "delete_surface",
  "hide",
]);

const LOCAL_UI_RESET_NAMES = new Set(["reset", "reset_form", "clear_form"]);

const ROLE_MUTATION_ACTION_REGEX =
  /(?:role|promote|demote|make_admin|grant_admin|revoke_admin|remove_admin|set_admin|admin_role|staff_role)/i;

const POS_MUTATION_ACTION_NAMES = new Set([
  "update_stock",
  "submit_restock",
  "restock",
  "restock_product",
  "adjust_stock",
  "add_stock",
  "update_price",
  "change_price",
  "set_price",
  "add_product",
  "create_product",
  "delete_product",
  "remove_product",
  "add_expense",
  "create_expense",
  "record_expense",
  "log_expense",
  "delete_expense",
  "remove_expense",
  "update_bill",
  "edit_bill",
  "delete_bill",
  "void_bill",
  "purge_store_data",
  "update_role",
  "change_role",
  "set_role",
  "promote_user",
  "demote_user",
  "make_admin",
  "revoke_admin",
]);

const STOCK_MUTATION_ACTION_NAMES = new Set([
  "update_stock",
  "submit_restock",
  "restock",
  "restock_product",
  "adjust_stock",
  "add_stock",
]);

const PRIMARY_OWNER_EMAIL = "suman.das.199972@gmail.com";

/**
 * Classifies and validates an A2UI `onAction` callback event with full Buzz POS security guards:
 * - Role promotion/demotion is strictly restricted to permanent Administrators (`isRealAdmin === true`),
 *   and NEVER allows self-demotion or demoting the primary owner / Super Admin.
 * - Blocks all POS mutations if `!isRealAdmin`.
 * - Enforces `MAX_A2UI_PRODUCT_STOCK` (10,000) and `MAX_A2UI_BILL_AMOUNT` (10,000).
 * - Routes POS mutations strictly through `validateClientAction` before reaching `handleExecuteAction`.
 */
export function classifyAndValidateA2uiAction(
  payload: A2uiActionEventPayload,
  options: {
    isRealAdmin: boolean;
    storeContext?: A2uiStoreContextLike;
    alreadyApplied?: boolean;
    validateAction?: (
      candidate: Record<string, unknown>,
      prompt: string,
      reply: string
    ) => A2uiPosActionCandidate | null;
  }
): A2uiActionRouteResult {
  const rawName = String(payload?.name || "").trim();
  const normalizedName = rawName.toLowerCase().replace(/[\s-]+/g, "_");
  const ctx = isPlainRecord(payload?.context) ? payload.context : {};
  const surfaceId = String(payload?.surfaceId || "buzz_surface").trim();

  if (!normalizedName) {
    return { kind: "blocked", reason: "Action name is missing." };
  }

  // 1. Local UI-only actions (always safe for all users)
  if (LOCAL_UI_DISMISS_NAMES.has(normalizedName)) {
    return { kind: "local_ui", operation: "dismiss", surfaceId };
  }
  if (LOCAL_UI_RESET_NAMES.has(normalizedName)) {
    return { kind: "local_ui", operation: "reset", surfaceId };
  }

  // 2. Role modification RBAC gate: strictly block non-admins (fail-closed)
  const serializedAll = `${rawName} ${JSON.stringify(ctx)}`;
  const isRoleAction =
    ROLE_MUTATION_ACTION_REGEX.test(normalizedName) ||
    /\b(?:make|promote|demote|grant|revoke|remove|change|set|update)\b[^.\n]{0,60}\b(?:admin|administrator|role|super\s*admin|owner|privilege)\b/i.test(
      serializedAll
    ) ||
    String(ctx.type || ctx.actionType || "").toUpperCase() === "UPDATE_ROLE";

  if (isRoleAction && !options.isRealAdmin) {
    return {
      kind: "blocked",
      reason:
        "Access Denied: Only permanent Administrators can promote, demote, or change user roles.",
    };
  }

  // 2.5 Check for blank "Custom" input before routing anywhere
  for (const val of Object.values(ctx)) {
    const list = Array.isArray(val) ? val : [val];
    for (const item of list) {
      if (typeof item === "string") {
        const lower = item.trim().toLowerCase();
        if (lower === "custom" || lower === "custom:") {
          return {
            kind: "blocked",
            reason: "Please enter a custom value before confirming.",
          };
        }
      }
    }
  }

  // Stock input cards are clarification steps. Route verified admin selections through Buzz AI
  // so it prepares a separate native mutation confirmation card; block non-admins immediately.
  const ctxActionType = firstString(ctx, ["actionType", "type"]).toLowerCase().replace(/[\s-]+/g, "_");
  const isStockMutationSubmission =
    STOCK_MUTATION_ACTION_NAMES.has(normalizedName) ||
    STOCK_MUTATION_ACTION_NAMES.has(ctxActionType);
  if (isStockMutationSubmission && !options.isRealAdmin) {
    return {
      kind: "blocked",
      reason:
        "Access Denied: Only permanent Administrators can execute store inventory, pricing, expense, or billing modifications.",
    };
  }
  const forceSendAsMessage = ctx.sendAsMessage === true || isStockMutationSubmission;
  // 3. Detect direct POS store mutations (skipped for follow-up card submissions).
  const effectiveMutationKey = forceSendAsMessage
    ? ""
    : POS_MUTATION_ACTION_NAMES.has(normalizedName)
      ? normalizedName
      : POS_MUTATION_ACTION_NAMES.has(ctxActionType)
        ? ctxActionType
        : "";

  if (effectiveMutationKey) {
    if (!options.isRealAdmin) {
      return {
        kind: "blocked",
        reason:
          "Access Denied: Only permanent Administrators can execute store inventory, pricing, expense, or billing modifications.",
      };
    }

    if (options.alreadyApplied) {
      return {
        kind: "blocked",
        reason: "This store change has already been applied.",
      };
    }

    const products = Array.isArray(options.storeContext?.products)
      ? options.storeContext!.products!
      : [];
    const recentBills = Array.isArray(options.storeContext?.recentBills)
      ? options.storeContext!.recentBills!
      : [];
    const otherCosts = Array.isArray(options.storeContext?.otherCosts)
      ? options.storeContext!.otherCosts!
      : [];

    const findProduct = () => {
      const pid = firstString(ctx, ["productId", "product_id", "itemId", "id"]);
      const pname = firstString(ctx, ["productName", "product_name", "product", "name", "item"]);
      if (pid) {
        const byId = products.find((p) => String(p.id || "") === pid);
        if (byId) return byId;
      }
      if (pname) {
        const lower = pname.toLowerCase();
        return (
          products.find((p) => String(p.name || "").toLowerCase() === lower) ||
          products.find((p) => String(p.name || "").toLowerCase().includes(lower))
        );
      }
      return undefined;
    };

    let candidateAction: A2uiPosActionCandidate | null = null;
    let summary = "";

    if (
      effectiveMutationKey === "update_stock" ||
      effectiveMutationKey === "submit_restock" ||
      effectiveMutationKey === "restock" ||
      effectiveMutationKey === "restock_product" ||
      effectiveMutationKey === "adjust_stock" ||
      effectiveMutationKey === "add_stock"
    ) {
      const matched = findProduct();
      const productName =
        firstString(ctx, ["productName", "product_name", "product", "name", "item"]) ||
        String(matched?.name || "");
      const productId = firstString(ctx, ["productId", "product_id", "itemId"]) || matched?.id;
      const currentStock = Number.isFinite(firstNumber(ctx, ["currentStock", "current_stock"]))
        ? firstNumber(ctx, ["currentStock", "current_stock"])
        : Number(matched?.stock ?? 0);

      const explicitNewStock = firstNumber(ctx, ["newStock", "new_stock", "targetStock"]);
      const explicitDelta = firstNumber(ctx, [
        "quantityChange",
        "quantity_change",
        "addQty",
        "restockQty",
        "qty",
        "quantity",
        "units",
        "amount",
      ]);

      let targetStock = explicitNewStock;
      let qtyChange = explicitDelta;
      if (!Number.isFinite(targetStock) && Number.isFinite(qtyChange)) {
        targetStock = currentStock + qtyChange;
      } else if (Number.isFinite(targetStock) && !Number.isFinite(qtyChange)) {
        qtyChange = targetStock - currentStock;
      }

      if (!productName && !productId) {
        return { kind: "blocked", reason: "Please select a product before updating stock." };
      }
      if (!Number.isFinite(targetStock) || targetStock < 0) {
        return { kind: "blocked", reason: "Please enter a valid non-negative stock quantity." };
      }
      if (targetStock > MAX_A2UI_PRODUCT_STOCK) {
        return {
          kind: "blocked",
          reason: `Cannot stock "${productName || "product"}" above the maximum limit of ${MAX_A2UI_PRODUCT_STOCK.toLocaleString("en-IN")} units.`,
        };
      }

      const roundedNewStock = Math.round(targetStock);
      candidateAction = {
        type: "UPDATE_STOCK",
        ...(productId ? { productId } : {}),
        productName: productName || "Product",
        currentStock,
        newStock: roundedNewStock,
        quantityChange: roundedNewStock - currentStock,
      };
      summary = `Updated stock for ${productName || "Product"} to ${roundedNewStock} units`;
    } else if (
      effectiveMutationKey === "update_price" ||
      effectiveMutationKey === "change_price" ||
      effectiveMutationKey === "set_price"
    ) {
      const matched = findProduct();
      const productName =
        firstString(ctx, ["productName", "product_name", "product", "name", "item"]) ||
        String(matched?.name || "");
      const productId = firstString(ctx, ["productId", "product_id", "itemId"]) || matched?.id;
      const newPrice = firstNumber(ctx, ["newPrice", "new_price", "price", "rate", "amount"]);
      if (!productName && !productId) {
        return { kind: "blocked", reason: "Please select a product before updating price." };
      }
      if (!Number.isFinite(newPrice) || newPrice <= 0) {
        return { kind: "blocked", reason: "Please enter a valid price greater than ₹0." };
      }
      if (newPrice > MAX_A2UI_BILL_AMOUNT) {
        return {
          kind: "blocked",
          reason: `Price cannot exceed ₹${MAX_A2UI_BILL_AMOUNT.toLocaleString("en-IN")}.`,
        };
      }
      candidateAction = {
        type: "UPDATE_PRICE",
        ...(productId ? { productId } : {}),
        productName: productName || "Product",
        currentPrice: matched?.price,
        newPrice: Math.round(newPrice * 100) / 100,
      };
      summary = `Updated price for ${productName || "Product"} to ₹${newPrice}`;
    } else if (
      effectiveMutationKey === "add_product" ||
      effectiveMutationKey === "create_product"
    ) {
      const name = firstString(ctx, ["name", "productName", "product_name", "title"]);
      const price = firstNumber(ctx, ["price", "rate", "sellingPrice"]);
      const stockRaw = firstNumber(ctx, ["stock", "initialStock", "qty", "quantity"]);
      const stock = Number.isFinite(stockRaw) ? Math.max(0, Math.round(stockRaw)) : 0;
      const category = firstString(ctx, ["category"]) || "fresh";
      if (!name) {
        return { kind: "blocked", reason: "Product name is required." };
      }
      if (!Number.isFinite(price) || price <= 0) {
        return { kind: "blocked", reason: "A valid selling price greater than ₹0 is required." };
      }
      if (price > MAX_A2UI_BILL_AMOUNT) {
        return {
          kind: "blocked",
          reason: `Price for "${name}" cannot exceed ₹${MAX_A2UI_BILL_AMOUNT.toLocaleString("en-IN")}.`,
        };
      }
      if (stock > MAX_A2UI_PRODUCT_STOCK) {
        return {
          kind: "blocked",
          reason: `Initial stock for "${name}" cannot exceed ${MAX_A2UI_PRODUCT_STOCK.toLocaleString("en-IN")} units.`,
        };
      }
      candidateAction = {
        type: "ADD_PRODUCT",
        name,
        price,
        stock,
        category,
      };
      summary = `Added product "${name}" (₹${price}, stock: ${stock})`;
    } else if (
      effectiveMutationKey === "delete_product" ||
      effectiveMutationKey === "remove_product"
    ) {
      const matched = findProduct();
      const productName =
        firstString(ctx, ["productName", "product_name", "name"]) || String(matched?.name || "");
      const productId = firstString(ctx, ["productId", "product_id", "id"]) || matched?.id;
      if (!productId && !productName) {
        return { kind: "blocked", reason: "Please specify which product to delete." };
      }
      candidateAction = {
        type: "DELETE_PRODUCT",
        ...(productId ? { productId } : {}),
        productName: productName || "Product",
        currentPrice: matched?.price,
        currentStock: matched?.stock,
      };
      summary = `Deleted product "${productName || productId}"`;
    } else if (
      effectiveMutationKey === "add_expense" ||
      effectiveMutationKey === "create_expense" ||
      effectiveMutationKey === "record_expense" ||
      effectiveMutationKey === "log_expense"
    ) {
      const title = firstString(ctx, ["title", "description", "note", "name", "reason"]);
      const amount = firstNumber(ctx, ["amount", "cost", "total", "value"]);
      const rawCategory = firstString(ctx, ["category", "expenseCategory"]).toLowerCase();
      const category =
        rawCategory === "borrow" || rawCategory === "due" || rawCategory === "other"
          ? rawCategory
          : "expense";
      if (!title) {
        return { kind: "blocked", reason: "Expense title is required." };
      }
      if (!Number.isFinite(amount) || amount <= 0) {
        return { kind: "blocked", reason: "Please enter a valid expense amount greater than ₹0." };
      }
      if (amount > MAX_A2UI_BILL_AMOUNT) {
        return {
          kind: "blocked",
          reason: `Expense amount cannot exceed ₹${MAX_A2UI_BILL_AMOUNT.toLocaleString("en-IN")}.`,
        };
      }
      candidateAction = {
        type: "ADD_EXPENSE",
        title,
        amount,
        category,
      };
      summary = `Recorded expense "${title}" (₹${amount})`;
    } else if (
      effectiveMutationKey === "delete_expense" ||
      effectiveMutationKey === "remove_expense"
    ) {
      const expenseId = firstString(ctx, ["expenseId", "expense_id", "id"]);
      const title = firstString(ctx, ["title", "name"]);
      const matched =
        otherCosts.find((e) => e.id === expenseId) ||
        (title
          ? otherCosts.find((e) => String(e.title || "").toLowerCase() === title.toLowerCase())
          : undefined);
      if (!expenseId && !matched?.id) {
        return { kind: "blocked", reason: "Could not identify the expense record to delete." };
      }
      candidateAction = {
        type: "DELETE_EXPENSE",
        expenseId: expenseId || matched?.id,
        title: title || matched?.title || "Expense",
        amount: matched?.amount ?? firstNumber(ctx, ["amount"]),
      };
      summary = `Deleted expense "${title || matched?.title || expenseId}"`;
    } else if (
      effectiveMutationKey === "update_bill" ||
      effectiveMutationKey === "edit_bill"
    ) {
      const billId = firstString(ctx, ["billId", "bill_id", "id"]);
      const newTotal = firstNumber(ctx, ["newTotal", "new_total", "total", "amount"]);
      const matched = recentBills.find((b) => b.id === billId);
      if (!billId) {
        return { kind: "blocked", reason: "Bill ID is required to update a bill." };
      }
      if (!Number.isFinite(newTotal) || newTotal < 0) {
        return { kind: "blocked", reason: "Please enter a valid bill total." };
      }
      if (newTotal > MAX_A2UI_BILL_AMOUNT) {
        return {
          kind: "blocked",
          reason: `Maximum bill total is ₹${MAX_A2UI_BILL_AMOUNT.toLocaleString("en-IN")}.`,
        };
      }
      candidateAction = {
        type: "UPDATE_BILL",
        billId,
        oldTotal: matched?.total,
        newTotal,
      };
      summary = `Updated bill #${billId.slice(0, 8)} to ₹${newTotal}`;
    } else if (
      effectiveMutationKey === "delete_bill" ||
      effectiveMutationKey === "void_bill"
    ) {
      const billId = firstString(ctx, ["billId", "bill_id", "id"]);
      const matched = recentBills.find((b) => b.id === billId);
      if (!billId) {
        return { kind: "blocked", reason: "Bill ID is required to delete a bill." };
      }
      candidateAction = {
        type: "DELETE_BILL",
        billId,
        total: matched?.total ?? firstNumber(ctx, ["total"]),
        itemsCount: matched?.items?.length,
      };
      summary = `Voided bill #${billId.slice(0, 8)}`;
    } else if (
      effectiveMutationKey === "update_role" ||
      effectiveMutationKey === "change_role" ||
      effectiveMutationKey === "set_role" ||
      effectiveMutationKey === "promote_user" ||
      effectiveMutationKey === "demote_user" ||
      effectiveMutationKey === "make_admin" ||
      effectiveMutationKey === "revoke_admin"
    ) {
      const accounts = Array.isArray(options.storeContext?.accounts)
        ? options.storeContext!.accounts!
        : [];
      const currentUser = options.storeContext?.currentUser;
      const targetUid = firstString(ctx, ["userId", "uid", "targetUid"]);
      const targetEmail = firstString(ctx, ["userEmail", "email", "targetEmail"]).toLowerCase();
      const targetName = firstString(ctx, ["userName", "displayName", "name", "user", "target"]);
      const matchedAcc =
        accounts.find((a) => targetUid && (a.uid === targetUid || a.allUids?.includes(targetUid))) ||
        accounts.find((a) => targetEmail && String(a.email || "").toLowerCase() === targetEmail) ||
        accounts.find(
          (a) =>
            targetName &&
            (String(a.displayName || "").toLowerCase() === targetName.toLowerCase() ||
              String(a.email || "").toLowerCase() === targetName.toLowerCase())
        );

      const resolvedUid = String(matchedAcc?.uid || targetUid || "").trim();
      const resolvedEmail = String(matchedAcc?.email || targetEmail || "").trim();
      const resolvedName = String(
        matchedAcc?.displayName || targetName || resolvedEmail || ""
      ).trim();

      const rawRoleVal = firstString(ctx, ["newRole", "role", "targetRole"]).toLowerCase();
      let isAdminRole: boolean;
      if (typeof ctx.isAdminRole === "boolean") {
        isAdminRole = ctx.isAdminRole;
      } else if (effectiveMutationKey === "promote_user" || effectiveMutationKey === "make_admin") {
        isAdminRole = true;
      } else if (effectiveMutationKey === "demote_user" || effectiveMutationKey === "revoke_admin") {
        isAdminRole = false;
      } else if (rawRoleVal === "admin" || rawRoleVal === "administrator") {
        isAdminRole = true;
      } else if (
        rawRoleVal === "user" ||
        rawRoleVal === "staff" ||
        rawRoleVal === "standard" ||
        rawRoleVal === "standard user"
      ) {
        isAdminRole = false;
      } else {
        return {
          kind: "blocked",
          reason: "Please specify whether to set the role to Admin or Standard User.",
        };
      }

      if (!resolvedUid && !resolvedEmail && !resolvedName) {
        return { kind: "blocked", reason: "Please select a user account first." };
      }

      const isSelfTarget = Boolean(
        currentUser &&
          ((currentUser.uid &&
            (resolvedUid === currentUser.uid || matchedAcc?.allUids?.includes(currentUser.uid))) ||
            (currentUser.email &&
              resolvedEmail &&
              resolvedEmail.toLowerCase() === currentUser.email.toLowerCase()))
      );
      const isPrimaryOwner = Boolean(
        matchedAcc?.isSuperAdmin ||
          resolvedEmail.toLowerCase() === PRIMARY_OWNER_EMAIL
      );

      if (isSelfTarget && !isAdminRole) {
        return {
          kind: "blocked",
          reason: "Security safeguard: You cannot demote your own Administrator account.",
        };
      }
      if (isPrimaryOwner && !isAdminRole) {
        return {
          kind: "blocked",
          reason: "Security safeguard: The primary Store Owner account cannot be demoted.",
        };
      }

      candidateAction = {
        type: "UPDATE_ROLE",
        ...(resolvedUid ? { userId: resolvedUid } : {}),
        ...(resolvedEmail ? { userEmail: resolvedEmail } : {}),
        userName: resolvedName || "Staff Member",
        newRole: isAdminRole ? "admin" : "user",
        isAdminRole,
      };
      summary = `Updated role for ${resolvedName || resolvedEmail} to ${
        isAdminRole ? "Admin" : "Standard User"
      }`;
    } else if (effectiveMutationKey === "purge_store_data") {
      return {
        kind: "blocked",
        reason:
          "Bulk store purge cannot be triggered directly from an inline widget. Ask Buzz AI explicitly to review the confirmation card.",
      };
    }

    if (!candidateAction) {
      return { kind: "blocked", reason: "Action parameters could not be validated." };
    }

    const validated = options.validateAction
      ? options.validateAction(
          candidateAction,
          `A2UI action ${effectiveMutationKey}`,
          summary
        )
      : candidateAction;

    if (!validated) {
      return {
        kind: "blocked",
        reason: "This action did not pass Buzz POS safety validation.",
      };
    }

    return {
      kind: "pos_mutation",
      action: validated,
      summary,
    };
  }

  // 4. Structured follow-up turn to Buzz AI — sends a natural user message automatically
  const cleanLabel = rawName
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());

  const hasEmptySelectionOnly =
    Object.keys(ctx).length > 0 &&
    Object.values(ctx).some((v) => Array.isArray(v) && v.length === 0) &&
    Object.values(ctx).every((v) =>
      Array.isArray(v) ? v.length === 0 : v === undefined || v === null || String(v).trim() === ""
    );

  if (hasEmptySelectionOnly) {
    return {
      kind: "blocked",
      reason: "Please choose an option before confirming.",
    };
  }

  const formatChoiceValue = (val: unknown): string => {
    if (Array.isArray(val)) {
      return val
        .map((item) => unwrapCustomToken(item).value)
        .filter(Boolean)
        .join(", ");
    }
    if (val && typeof val === "object") {
      return JSON.stringify(val);
    }
    return unwrapCustomToken(val).value;
  };

  // Build crisp, natural auto-sent user messages for Buzz quick-pick cards
  const isStockPick =
    normalizedName === "choose_stock" ||
    normalizedName === "pick_stock" ||
    normalizedName === "select_stock" ||
    (forceSendAsMessage && isStockMutationSubmission);

  if (isStockPick) {
    const explicitTargetStock = firstNumber(ctx, ["newStock", "new_stock", "targetStock"]);
    const hasExplicitTargetStock = Number.isFinite(explicitTargetStock);
    const qtyNum = firstNumber(ctx, [
      "quantity",
      "quantityChange",
      "restockQty",
      "addQty",
      "qty",
      "units",
      "stock",
      "amount",
      "choice",
      "selection",
      "value",
      ...(hasExplicitTargetStock ? [] : ["newStock", "new_stock", "targetStock"]),
    ]);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      return {
        kind: "blocked",
        reason: "Please enter a valid quantity greater than 0.",
      };
    }
    if (qtyNum > MAX_A2UI_PRODUCT_STOCK) {
      return {
        kind: "blocked",
        reason: `Quantity cannot exceed ${MAX_A2UI_PRODUCT_STOCK.toLocaleString("en-IN")} units.`,
      };
    }
    const roundedQty = Math.round(qtyNum);
    const productName = firstString(ctx, ["productName", "product_name", "product", "name", "item"]);
    const intent = firstString(ctx, ["intent"]).toLowerCase();
    const price = firstNumber(ctx, ["price", "rate"]);
    const category = firstString(ctx, ["category"]);

    let prompt = "";
    if (intent === "initial_stock" && productName) {
      const details: string[] = [];
      if (Number.isFinite(price) && price > 0) details.push(`price ₹${price}`);
      details.push(`stock ${roundedQty}`);
      if (category) details.push(`${category} category`);
      prompt = `Add ${productName} with ${details.join(", ")}`;
    } else if (hasExplicitTargetStock && productName) {
      prompt = `Set stock of ${productName} to ${Math.round(explicitTargetStock)} units`;
    } else if (productName) {
      prompt = `Add ${roundedQty} stock to ${productName}`;
    } else {
      prompt = `Add ${roundedQty} units of stock`;
    }

    return {
      kind: "agent_followup",
      prompt,
      displayLabel: `+${roundedQty} units`,
      actionName: rawName,
      context: ctx,
    };
  }

  const isCategoryPick =
    normalizedName === "select_category" ||
    normalizedName === "choose_category" ||
    normalizedName === "pick_category";

  if (isCategoryPick) {
    const rawCat = formatChoiceValue(
      ctx.category ?? ctx.choice ?? ctx.selection ?? ctx.value ?? ctx.option
    );
    if (!rawCat) {
      return { kind: "blocked", reason: "Please choose a category before confirming." };
    }
    const prettyCat =
      rawCat.toLowerCase() === "cold drinks"
        ? "Cold Drinks"
        : rawCat.charAt(0).toUpperCase() + rawCat.slice(1);
    const productName = firstString(ctx, ["productName", "product_name", "product", "name", "item"]);
    const price = firstNumber(ctx, ["price", "rate"]);
    const stock = firstNumber(ctx, ["stock", "qty", "quantity", "initialStock"]);

    let prompt = "";
    if (productName) {
      const specs: string[] = [];
      if (Number.isFinite(price) && price > 0) specs.push(`₹${price}`);
      if (Number.isFinite(stock) && stock >= 0) specs.push(`stock ${Math.round(stock)}`);
      prompt =
        specs.length > 0
          ? `Add ${productName} (${specs.join(", ")}) in ${prettyCat} category`
          : `Put ${productName} in ${prettyCat} category`;
    } else {
      prompt = `Use ${prettyCat} category`;
    }

    return {
      kind: "agent_followup",
      prompt,
      displayLabel: prettyCat,
      actionName: rawName,
      context: ctx,
    };
  }

  // 4.0 AI-authored sendTemplate (lets the AI invent ANY interactive picker card and exact follow-up sentence)
  const sendTemplate = typeof ctx.sendTemplate === "string" ? ctx.sendTemplate.trim() : "";
  if (sendTemplate) {
    const rawPicked = formatChoiceValue(
      ctx.choice ?? ctx.selection ?? ctx.value ?? ctx.option ?? ctx.category ?? ctx.quantity ?? ctx.price
    );
    if (!rawPicked) {
      return { kind: "blocked", reason: "Please choose an option before confirming." };
    }
    const mode = String(ctx.customMode || "").trim().toLowerCase();
    let finalVal = rawPicked;
    let displayLabel = rawPicked;
    if (mode === "currency" || mode === "units" || mode === "number") {
      const parsedNum = parseFiniteNum(rawPicked);
      if (!Number.isFinite(parsedNum) || parsedNum <= 0) {
        return {
          kind: "blocked",
          reason:
            mode === "currency"
              ? "Please enter a valid price greater than ₹0."
              : "Please enter a valid number greater than 0.",
        };
      }
      const cap = mode === "currency" ? MAX_A2UI_BILL_AMOUNT : MAX_A2UI_PRODUCT_STOCK;
      if (parsedNum > cap) {
        return {
          kind: "blocked",
          reason:
            mode === "currency"
              ? `Price cannot exceed ₹${cap.toLocaleString("en-IN")}.`
              : `Quantity cannot exceed ${cap.toLocaleString("en-IN")} units.`,
        };
      }
      const cleanNum =
        mode === "units" ? Math.round(parsedNum) : Math.round(parsedNum * 100) / 100;
      finalVal = String(cleanNum);
      displayLabel =
        mode === "currency"
          ? `₹${cleanNum}`
          : mode === "units"
            ? `+${cleanNum} units`
            : String(cleanNum);
    }

    const matchedProdCat = matchCanonicalProductCategory(finalVal);
    if (
      !mode &&
      matchedProdCat &&
      /\b(?:category|section)\b/i.test(sendTemplate)
    ) {
      const prettyCat =
        matchedProdCat === "cold drinks"
          ? "Cold Drinks"
          : matchedProdCat === "frozen"
            ? "Frozen"
            : "Fresh";
      finalVal = prettyCat;
      displayLabel = prettyCat;
    }

    const prompt = /\{(?:choice|value|selection)\}/i.test(sendTemplate)
      ? sendTemplate.replace(/\{(?:choice|value|selection)\}/gi, finalVal).trim()
      : `${sendTemplate} ${finalVal}`.trim();

    return {
      kind: "agent_followup",
      prompt,
      displayLabel,
      actionName: rawName,
      context: ctx,
    };
  }

  // 4.1 Price quick-pick
  const isPricePick =
    normalizedName === "choose_price" ||
    normalizedName === "pick_price" ||
    normalizedName === "select_price";

  if (isPricePick) {
    const priceNum = firstNumber(ctx, ["price", "newPrice", "rate", "amount", "choice", "value"]);
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      return { kind: "blocked", reason: "Please enter a valid price greater than ₹0." };
    }
    if (priceNum > MAX_A2UI_BILL_AMOUNT) {
      return {
        kind: "blocked",
        reason: `Price cannot exceed ₹${MAX_A2UI_BILL_AMOUNT.toLocaleString("en-IN")}.`,
      };
    }
    const cleanPrice = Math.round(priceNum * 100) / 100;
    const productName = firstString(ctx, ["productName", "product_name", "product", "name", "item"]);
    const stock = firstNumber(ctx, ["stock", "qty", "quantity"]);
    const category = firstString(ctx, ["category"]);

    let prompt = "";
    if (productName) {
      const extra: string[] = [];
      if (Number.isFinite(stock) && stock >= 0) extra.push(`stock ${Math.round(stock)}`);
      if (category) extra.push(`${category} category`);
      prompt =
        extra.length > 0
          ? `Add ${productName} at ₹${cleanPrice} (${extra.join(", ")})`
          : `Set price of ${productName} to ₹${cleanPrice}`;
    } else {
      prompt = `Set price to ₹${cleanPrice}`;
    }

    return {
      kind: "agent_followup",
      prompt,
      displayLabel: `₹${cleanPrice}`,
      actionName: rawName,
      context: ctx,
    };
  }

  const isExpenseCategoryPick =
    normalizedName === "select_expense_category" ||
    normalizedName === "choose_expense_category";

  if (isExpenseCategoryPick) {
    const rawCat = formatChoiceValue(
      ctx.category ?? ctx.choice ?? ctx.selection ?? ctx.value ?? ctx.option
    );
    if (!rawCat) {
      return { kind: "blocked", reason: "Please choose a category before confirming." };
    }
    const prettyCat = rawCat.charAt(0).toUpperCase() + rawCat.slice(1);
    const title = firstString(ctx, ["title", "description", "name"]);
    const amount = firstNumber(ctx, ["amount", "cost", "total"]);
    const prompt =
      title && Number.isFinite(amount) && amount > 0
        ? `Log ₹${amount} for ${title} under ${prettyCat} category`
        : title
          ? `Log ${title} under ${prettyCat} category`
          : `Use ${prettyCat} category`;

    return {
      kind: "agent_followup",
      prompt,
      displayLabel: prettyCat,
      actionName: rawName,
      context: ctx,
    };
  }

  const meaningfulEntries = Object.entries(ctx)
    .filter(([k]) => k !== "sendAsMessage" && k !== "intent" && k !== "customMode" && k !== "sendTemplate")
    .map(([k, v]) => [k, formatChoiceValue(v)] as const)
    .filter(([, formatted]) => formatted.length > 0)
    .slice(0, 6);

  let prompt = cleanLabel;
  if (meaningfulEntries.length === 1) {
    const [onlyKey, onlyVal] = meaningfulEntries[0];
    const genericKey = /^(?:choice|option|selection|selected|value|answer|pick|product|productName)$/i.test(
      onlyKey
    );
    prompt = genericKey
      ? onlyVal
      : `${onlyKey.replace(/([A-Z])/g, " $1").replace(/[_-]+/g, " ").trim()}: ${onlyVal}`;
  } else if (meaningfulEntries.length > 1) {
    const parts = meaningfulEntries.map(([k, v]) => {
      if (/^(?:choice|option|selection|selected|value|answer|pick)$/i.test(k)) {
        return v;
      }
      const prettyKey = k
        .replace(/([A-Z])/g, " $1")
        .replace(/[_-]+/g, " ")
        .trim()
        .replace(/^\w/, (c) => c.toUpperCase());
      return `${prettyKey}: ${v}`;
    });
    prompt = parts.join(" · ");
  }

  return {
    kind: "agent_followup",
    prompt,
    displayLabel:
      meaningfulEntries.length > 0
        ? meaningfulEntries[meaningfulEntries.length - 1][1]
        : cleanLabel,
    actionName: rawName,
    context: ctx,
  };
}

function extractProductHintFromContext(
  replyText: string,
  lastUserPrompt: string,
  storeContext?: A2uiStoreContextLike,
  recentUserMessages: readonly string[] = []
): { name: string; price?: number; stock?: number } {
  const prompt = String(lastUserPrompt || "").trim();
  const reply = String(replyText || "").trim();
  const historyText = recentUserMessages
    .slice(-6)
    .map((m) => String(m || "").trim())
    .filter(Boolean)
    .join("\n");
  const allUserText = historyText
    ? historyText.includes(prompt)
      ? historyText
      : `${historyText}\n${prompt}`
    : prompt;
  const combined = `${allUserText}\n${reply}`;

  // 1. Check exact/partial match against live store catalog products first
  const products = Array.isArray(storeContext?.products) ? storeContext!.products! : [];
  let matchedCatalogName = "";
  const lowerCombined = combined.toLowerCase();
  for (const p of products) {
    const pName = String(p?.name || "").trim();
    if (pName.length >= 2 && lowerCombined.includes(pName.toLowerCase())) {
      if (pName.length > matchedCatalogName.length) {
        matchedCatalogName = pName;
      }
    }
  }

  let name = matchedCatalogName;
  if (!name) {
    const cleanCandidate = (raw: string): string =>
      raw
        .replace(/^(?:a|an|the|new|product|item|stock|more|some|called|named)\s+/i, "")
        .replace(/\s+(?:price|stock|qty|quantity|units?|as|to|in|for|with|at|of)$/i, "")
        .replace(/["'“”‘’*`]+/g, "")
        .replace(/[.!?,;:]+$/g, "")
        .trim();

    const isUsableName = (cand: string): boolean =>
      cand.length >= 2 &&
      !/^(?:this|that|it|product|item|stock|category|section|fresh|frozen|cold\s*drinks?|price|quantity|unit|units|initial|starting|selling|new)$/i.test(
        cand
      );

    const candidateSources = [
      // Quoted product name in AI reply: To add "Cat" as a new product...
      reply.match(/["'“]([^"'”\n]{2,36})["'”]/),
      // AI reply patterns: "...for Cat?", "...of Cat?", "...does Cat belong...", "...should Cat go..."
      reply.match(
        /\b(?:price|stock(?:\s+quantity)?|quantity|units?|category)\s+(?:for|of)\s+\*?\*?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,32}?)\*?\*?(?=\?|\.|!|,|\s+(?:go|be|in|to|at|with|start)|$)/i
      ),
      reply.match(
        /\b(?:does|should|will|would)\s+\*?\*?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,32}?)\*?\*?\s+(?:belong|go|be|start|have|cost)\b/i
      ),
      // Prompt patterns: "Set price to 10 for Cat", "Set price of Cat to 10", "Add a new product called cat"
      allUserText.match(
        /\b(?:for|of)\s+["']?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,32}?)(?=["']?(?:\s+(?:to|in|at|with|price|stock|category|₹)|[.!?,;]|$))/i
      ),
      allUserText.match(
        /\b(?:called|named)\s+["']?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,36}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|units?|category|in|₹|rs\.?)|[.!?,;]|$))/i
      ),
      allUserText.match(
        /\b(?:add|create|new|restock|refill|update(?:\s+stock\s+(?:of|for))?|put)\s+(?:(?:a|an|the|new)\s+)*(?:product|item)?\s*["']?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,36}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|units?|category|in|₹|rs\.?|,|$)|\d|[.!?,;]|$))/i
      ),
      reply.match(
        /(?:price\s+of|stock\s+(?:for|of)|should|place|add)\s+\*?\*?([A-Z][A-Za-z0-9\s.&'-]{1,32}?)\*?\*?(?:\?|\s+(?:go|be|in|to|at|with))/
      ),
    ];

    for (const m of candidateSources) {
      if (m && m[1]) {
        const candidate = cleanCandidate(m[1]);
        if (isUsableName(candidate)) {
          name = candidate;
          break;
        }
      }
    }
  }

  const priceMatch =
    allUserText.match(/(?:₹|rs\.?\s*)(\d+(?:\.\d+)?)/i) ||
    allUserText.match(/(?:price|rate|mrp)\s*(?:is|of|to|=|:)?\s*₹?\s*(\d+(?:\.\d+)?)/i);
  const price = priceMatch ? Number(priceMatch[1]) : undefined;

  const stockMatch =
    allUserText.match(/(?:stock|qty|quantity)\s*(?:is|of|to|=|:)?\s*(\d+)/i) ||
    allUserText.match(/(\d+)\s*(?:units?|pcs?|pieces?|stock)/i);
  const stock = stockMatch ? Math.round(Number(stockMatch[1])) : undefined;

  return {
    name,
    ...(price && Number.isFinite(price) && price > 0 ? { price } : {}),
    ...(stock !== undefined && Number.isFinite(stock) && stock >= 0 ? { stock } : {}),
  };
}

/**
 * Prevents the AI from silently assuming unstated price, stock, or category on a single
 * ADD_PRODUCT action. Checks the recent user turns in the conversation; if a required detail
 * was never specified by the user, intercepts the guessed action and returns ONE sleek
 * 3-option picker card so the user can choose cleanly instead of accepting an assumption.
 */
export interface MissingProductFieldIntercept {
  missingField: "price" | "stock" | "category";
  promptReply: string;
  a2uiMessages: A2uiEnvelope[];
}

export function interceptAssumedProductAction(
  action: Record<string, unknown> | null | undefined,
  recentUserMessages: readonly string[],
  options?: { hasAttachments?: boolean; surfaceId?: string }
): MissingProductFieldIntercept | null {
  if (!action || action.type !== "ADD_PRODUCT") return null;
  if (options?.hasAttachments) return null;
  if (Array.isArray(action.products) && action.products.length > 1) return null;

  const prodName = String(
    action.name ||
      (Array.isArray(action.products) && isPlainRecord(action.products[0])
        ? action.products[0].name
        : "") ||
      ""
  ).trim();
  if (!prodName) return null;

  const recentText = recentUserMessages
    .slice(-6)
    .map((m) => String(m || "").trim())
    .filter(Boolean)
    .join("\n");
  if (!recentText) return null;

  const rLower = recentText.toLowerCase();
  const surfaceId = options?.surfaceId || "buzz_missing_field";

  // Detect whether the user actually provided price, stock, and category across recent turns
  const hasTwoNumberPair = /\b\d+(?:\.\d+)?\s*(?:,|\/|\band\b|\s)\s*\d+\b/.test(recentText);
  const userMentionedPrice =
    /(?:₹|rs\.?\s*\d|\d\s*(?:rupees?|rs\.?|taka|টাকা|रुपये)|\b(?:price|rate|mrp|cost|dam|দাম|कीमत)\b[^\n]{0,18}\d|\bat\s+₹?\d)/i.test(
      recentText
    ) || hasTwoNumberPair;

  const userMentionedStock =
    /(?:\b(?:stock|qty|quantity|units?|pcs?|pieces?|স্টক|পরিমাণ|स्टॉक)\b[^\n]{0,16}\d|\d\s*(?:stock|units?|pcs?|pieces?|টা|টি|পিস)\b|\b(?:zero|0)\s*(?:stock|units?)\b)/i.test(
      recentText
    ) || hasTwoNumberPair;

  const userMentionedCategory =
    /\b(?:fresh|frozen|cold\s*drinks?|beverage|beverages|soft\s*drinks?)\b/i.test(rLower);

  const actionPrice = Number(action.price);
  const actionStock = Number(action.stock);

  if (!userMentionedPrice) {
    const knownParts: string[] = [];
    if (userMentionedStock && Number.isFinite(actionStock) && actionStock >= 0) {
      knownParts.push(`stock ${Math.round(actionStock)}`);
    }
    if (userMentionedCategory && typeof action.category === "string" && action.category) {
      knownParts.push(`${action.category} category`);
    }
    const suffix = knownParts.length > 0 ? ` (${knownParts.join(", ")})` : "";
    return {
      missingField: "price",
      promptReply: `Before adding **${prodName}**, what selling price should I set?`,
      a2uiMessages: buildQuickPickA2uiCard({
        surfaceId,
        kicker: "PRICE",
        title: "Choose selling price",
        subtitle: `What price should ${prodName} be sold at?`,
        options: [
          { label: "₹20", value: "20" },
          { label: "₹50", value: "50" },
          { label: "Custom", value: "custom" },
        ],
        defaultValue: "20",
        actionName: "choose_price",
        customMode: "currency",
        customPlaceholder: "Enter price in ₹...",
        sendTemplate: `Add ${prodName} at ₹{choice}${suffix}`,
        extraContext: { productName: prodName },
      }),
    };
  }

  if (!userMentionedStock) {
    const priceSpec =
      Number.isFinite(actionPrice) && actionPrice > 0 ? ` ₹${actionPrice}` : "";
    const catSpec =
      userMentionedCategory && typeof action.category === "string" && action.category
        ? ` in ${action.category} category`
        : "";
    return {
      missingField: "stock",
      promptReply: `How much initial stock should **${prodName}** start with?`,
      a2uiMessages: buildQuickPickA2uiCard({
        surfaceId,
        kicker: "INITIAL STOCK",
        title: "Choose starting stock",
        subtitle: `How many units of ${prodName} do you have?`,
        options: [
          { label: "+25 units", value: "25" },
          { label: "+50 units", value: "50" },
          { label: "Custom", value: "custom" },
        ],
        defaultValue: "25",
        actionName: "choose_stock",
        customMode: "units",
        customPlaceholder: "Enter custom stock...",
        sendTemplate: `Add ${prodName}${priceSpec} with {choice} stock${catSpec}`,
        extraContext: {
          productName: prodName,
          intent: "initial_stock",
          ...(Number.isFinite(actionPrice) && actionPrice > 0 ? { price: actionPrice } : {}),
        },
      }),
    };
  }

  if (!userMentionedCategory) {
    const specs: string[] = [];
    if (Number.isFinite(actionPrice) && actionPrice > 0) specs.push(`₹${actionPrice}`);
    if (Number.isFinite(actionStock) && actionStock >= 0) specs.push(`stock ${Math.round(actionStock)}`);
    const specStr = specs.length > 0 ? ` (${specs.join(", ")})` : "";
    return {
      missingField: "category",
      promptReply: `Which category should **${prodName}** be placed in?`,
      a2uiMessages: buildQuickPickA2uiCard({
        surfaceId,
        kicker: "CATEGORY",
        title: "Choose category",
        subtitle: `Which section should ${prodName}${specStr} go in?`,
        options: [
          { label: "Fresh", value: "fresh" },
          { label: "Frozen", value: "frozen" },
          { label: "Cold Drinks", value: "cold drinks" },
        ],
        defaultValue: "fresh",
        actionName: "choose_category",
        extraContext: {
          productName: prodName,
          ...(Number.isFinite(actionPrice) && actionPrice > 0 ? { price: actionPrice } : {}),
          ...(Number.isFinite(actionStock) && actionStock >= 0 ? { stock: Math.round(actionStock) } : {}),
          category: { path: "/choice" },
        },
      }),
    };
  }

  return null;
}

export interface PendingProductAddDraft {
  name: string;
  price?: number;
  stock?: number;
  category?: "fresh" | "frozen" | "cold drinks";
  currentParticipates: boolean;
}

function cleanExtractedProductDraftName(raw: string): string {
  return String(raw || "")
    .replace(/^["'`*]+|["'`*]+$/g, "")
    .replace(/^(?:a|an|the|new|product|item|named|called)\s+/i, "")
    .replace(/\s+(?:with|at|for|of|in|as|to|category|section)$/i, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim();
}

function extractProductNameFromWizardTurn(text: string, role: "user" | "assistant"): string {
  const s = String(text || "").trim();
  if (!s) return "";

  if (role === "assistant") {
    const m =
      s.match(/\b(?:to\s+add|let'?s\s+set\s+up|before\s+adding|adding)\s+["'*]{1,2}([^"'*\n]{2,40})["'*]{1,2}/i) ||
      s.match(/\b(?:category|price|stock(?:\s+quantity)?)\s+(?:for|of)\s+["'*]{0,2}([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,36}?)(?=["'*]{0,2}(?:[?.!,:]|\s+(?:belong|go|should|is|to\b)|$))/i);
    return m && m[1] ? cleanExtractedProductDraftName(m[1]) : "";
  }

  const m =
    s.match(
      /\b(?:called|named)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|category|in|as|₹|rs\.?)|[.!?,;]|$))/i
    ) ||
    s.match(
      /\b(?:add|create|make)\s+(?:(?:a|an|the|new)\s+)*(?:p?roduc?t|prodcut|prouct|item)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|category|in|as|₹|rs\.?)|[.!?,;]|$))/i
    ) ||
    s.match(
      /\b(?:add|create|make)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)\s+as\s+a\s+new\s+(?:p?roduc?t|prodcut|prouct|item)\b/i
    ) ||
    s.match(
      /\b(?:set\s+(?:price|stock)\s+of|put)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,40}?)(?=["']?\s+(?:to|in)\b)/i
    ) ||
    s.match(
      /\bset\s+(?:price|stock)\s+to\s+[^\n]{1,24}?\s+for\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,36}?)(?=["']?(?:[.!?,;]|$))/i
    ) ||
    s.match(
      /^\s*["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,36}?)\s+category\s+is\s+(?:fresh|frozen|cold\s*drinks?)\b/i
    ) ||
    s.match(
      /^\s*(?:please\s+)?(?:add|create)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,36}?)(?=["']?(?:\s+(?:at\s+₹?\d|₹\d|with\s+\d|in\s+(?:fresh|frozen|cold)|\(|\d)|[.!?,;]|$))/i
    );
  if (!m || !m[1]) return "";
  const cleaned = cleanExtractedProductDraftName(m[1]);
  if (/^(?:stock|units?|price|expense|cost|borrow|due|bill|sale|sales|product|item|this|that|it|more)$/i.test(cleaned)) {
    return "";
  }
  return cleaned;
}

/**
 * Inspects recent conversation history + current prompt to extract an active multi-turn
 * ADD_PRODUCT draft (name + whatever subset of price, stock, category the user has provided).
 */
export function extractPendingProductAddDraft(
  rawPrompt: string,
  replyText: string = "",
  conversationHistory: ReadonlyArray<{ role?: string; content?: string }> = [],
  existingProductNames: readonly string[] = []
): PendingProductAddDraft | null {
  const currentPrompt = String(rawPrompt || "").trim();
  if (!currentPrompt) return null;

  const pLower = currentPrompt.toLowerCase();
  if (
    /\b(?:how\s+much\s+(?:sales?|revenue|profit)|today'?s?\s+(?:sales?|revenue|bills?)|delete|remove|purge|void|expense|borrow|udhar|udhaar|show\s+(?:bills?|sales?|expenses?|catalog|inventory)|who\s+is|list\s+all|cancel|never\s*mind|forget\s+it|stop\s+adding)\b/i.test(
      pLower
    ) &&
    !/\b(?:not\s+added|add\s+it|create\s+it|all\s+the\s+details)\b/i.test(pLower)
  ) {
    return null;
  }

  const turns = [
    ...(Array.isArray(conversationHistory) ? conversationHistory.slice(-10) : []).map((t) => ({
      role: (t?.role === "assistant" ? "assistant" : "user") as "user" | "assistant",
      content: String(t?.content || "").trim(),
    })),
    { role: "user" as const, content: currentPrompt },
  ].filter((t) => t.content.length > 0);

  if (turns.length < 2) return null;

  const existingSet = new Set(
    existingProductNames.map((n) => String(n || "").trim().toLowerCase()).filter(Boolean)
  );

  const explicitAddIntentRegex =
    /\b(?:add|create|make|new|register|insert)\s+(?:(?:a|an|the|new)\s+)*(?:p?roduc?t|prodcut|prouct|item)\b|\b(?:p?roduc?t|prodcut|prouct|item)\s+(?:add|create|make)\b|\bas\s+a\s+new\s+(?:p?roduc?t|prodcut|prouct|item)\b|(?:প্রোডাক্ট|পণ্য|আইটেম)\s*(?:অ্যাড|যোগ|বানাও|করো)|(?:प्रोडक्ट|आइटम)\s*(?:ऐड|जोड़|बनाओ)/i;
  const shortAddUserRegex =
    /^\s*(?:please\s+)?(?:add|create)\s+["']?[a-zA-Z\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{1,36}["']?[.!?]?\s*$/i;
  const assistantWizardKickoffRegex =
    /\b(?:to\s+add|let'?s\s+set\s+up|before\s+adding)\s+["'*]{1,2}[^"'*\n]{2,40}["'*]{1,2}[\s\S]{0,120}\b(?:price|stock|category)\b/i;

  let startIdx = -1;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (
      t.role === "assistant" &&
      /\b(?:successfully\s+added\s+to\s+(?:your\s+)?(?:store|catalog)|saved\s+to\s+your\s+catalog|has\s+been\s+deleted|purged)\b/i.test(
        t.content
      )
    ) {
      break;
    }
    if (
      t.role === "user" &&
      i < turns.length - 1 &&
      /\b(?:delete|remove|purge|void|expense|borrow|udhar|today'?s?\s+sales|how\s+much\s+sales)\b/i.test(
        t.content
      ) &&
      !explicitAddIntentRegex.test(t.content)
    ) {
      break;
    }

    if (t.role === "user" && explicitAddIntentRegex.test(t.content)) {
      startIdx = i;
    } else if (
      t.role === "user" &&
      shortAddUserRegex.test(t.content) &&
      !/\b(?:stock|units?|qty|quantity|expense|cost|borrow|due|udhar|bill|sale)\b/i.test(t.content)
    ) {
      const candidate = extractProductNameFromWizardTurn(t.content, "user");
      if (candidate && !existingSet.has(candidate.toLowerCase())) {
        startIdx = i;
      }
    } else if (t.role === "assistant" && assistantWizardKickoffRegex.test(t.content)) {
      startIdx = i > 0 && turns[i - 1].role === "user" ? i - 1 : i;
    }
  }

  if (startIdx === -1) return null;

  const slice = turns.slice(startIdx);
  let rawName = extractProductNameFromWizardTurn(slice[0].content, slice[0].role);
  if (!rawName) {
    for (let i = 1; i < slice.length; i++) {
      const candidate = extractProductNameFromWizardTurn(slice[i].content, slice[i].role);
      if (candidate) {
        rawName = candidate;
        break;
      }
    }
  }
  if (!rawName || rawName.length < 2) return null;

  const lowerName = rawName.toLowerCase();
  if (existingSet.has(lowerName)) {
    return null;
  }

  let price: number | undefined;
  let stock: number | undefined;
  let category: "fresh" | "frozen" | "cold drinks" | undefined;

  for (let i = 0; i < slice.length; i++) {
    const t = slice[i];
    if (t.role !== "user") continue;
    const text = t.content;
    const prevAssistant =
      i > 0 && slice[i - 1].role === "assistant" ? slice[i - 1].content.toLowerCase() : "";

    const priceMatch =
      text.match(/(?:price|rate|mrp|cost|dam|দাম|कीमत)[^\n]{0,24}?(?:₹|rs\.?\s*)?(\d+(?:\.\d+)?)/i) ||
      text.match(/(?:₹|rs\.?\s*)(\d+(?:\.\d+)?)/i) ||
      text.match(/(\d+(?:\.\d+)?)\s*(?:rupees?|rs\.?|taka|টাকা|रुपये)\b/i);
    if (priceMatch) {
      const n = Number(priceMatch[1]);
      if (Number.isFinite(n) && n > 0) price = n;
    } else if (
      /\b(?:price|rate|mrp|selling\s+price)\b/.test(prevAssistant) &&
      /^\s*₹?\s*(\d+(?:\.\d+)?)\s*$/.test(text)
    ) {
      const n = Number(text.replace(/[^\d.]/g, ""));
      if (Number.isFinite(n) && n > 0) price = n;
    }

    const stockMatch =
      text.match(/(?:stock|quantity|qty|স্টক|পরিমাণ|स्टॉक)[^\n]{0,24}?(\d+)\b/i) ||
      text.match(/\b(\d+)\s*(?:units?|pcs?|pieces?|stock|টা|টি|পিস)\b/i);
    if (stockMatch) {
      const n = Math.round(Number(stockMatch[1]));
      if (Number.isFinite(n) && n >= 0) stock = n;
    } else if (
      /\b(?:stock|quantity|qty|units?)\b/.test(prevAssistant) &&
      /^\s*\+?\s*(\d+)\s*(?:units?)?\s*$/i.test(text)
    ) {
      const n = Math.round(Number(text.replace(/[^\d]/g, "")));
      if (Number.isFinite(n) && n >= 0) stock = n;
    }

    const pairMatch = text.match(/^\s*(\d+(?:\.\d+)?)\s*(?:,|\/|\band\b|\s+)\s*(\d+)\s*$/i);
    if (pairMatch) {
      if (price === undefined) {
        const p = Number(pairMatch[1]);
        if (Number.isFinite(p) && p > 0) price = p;
      }
      if (stock === undefined) {
        const s = Math.round(Number(pairMatch[2]));
        if (Number.isFinite(s) && s >= 0) stock = s;
      }
    }

    const catMatch = text.match(/\b(cold\s*drinks?|frozen|fresh)\b/i);
    if (catMatch) {
      const c = catMatch[1].toLowerCase().replace(/\s+/g, " ");
      category = c.startsWith("cold")
        ? "cold drinks"
        : c === "frozen"
          ? "frozen"
          : "fresh";
    }
  }

  const currentParticipates =
    pLower.includes(lowerName) ||
    /\b(?:fresh|frozen|cold\s*drinks?|category|section|price|stock|units?|qty|quantity|₹|rs\.?|not\s+added|add\s+it|create\s+it|all\s+the\s+details|confirm|go\s+ahead|yes|do\s+it)\b/i.test(
      pLower
    ) ||
    /^\s*₹?\+?\d+(?:\.\d+)?\s*(?:units?)?\s*$/i.test(currentPrompt) ||
    /\b(?:frozen|fresh|cold\s*drinks?|added|cozied|slide|section|catalog)\b/i.test(replyText);

  return {
    name: rawName,
    ...(price !== undefined ? { price } : {}),
    ...(stock !== undefined ? { stock } : {}),
    ...(category ? { category } : {}),
    currentParticipates,
  };
}

/**
 * Mid-wizard continuation guard:
 * When the user is partway through adding a new product across turns (e.g., picked "Cold Drinks"
 * for "Cat", still missing price & stock) and the AI gets sidetracked (jokes/stops without an
 * action card or A2UI prompt), deterministically advances the wizard to the next missing field.
 */
export function continueIncompleteProductAddFromConversation(
  rawPrompt: string,
  replyText: string = "",
  conversationHistory: ReadonlyArray<{ role?: string; content?: string }> = [],
  existingProductNames: readonly string[] = [],
  surfaceId: string = "buzz_continue_product"
): MissingProductFieldIntercept | null {
  const draft = extractPendingProductAddDraft(
    rawPrompt,
    replyText,
    conversationHistory,
    existingProductNames
  );
  if (!draft || !draft.currentParticipates) return null;

  // Require at least one field already provided so we only continue an active wizard
  const hasAnyField =
    draft.price !== undefined || draft.stock !== undefined || Boolean(draft.category);
  if (!hasAnyField) return null;

  // If all 3 fields are already present, inferAddProductFromConversation handles emitting ADD_PRODUCT
  if (draft.price !== undefined && draft.stock !== undefined && draft.category) {
    return null;
  }

  const prodName =
    draft.name === draft.name.toLowerCase()
      ? draft.name.charAt(0).toUpperCase() + draft.name.slice(1)
      : draft.name;
  const prettyCat =
    draft.category === "cold drinks"
      ? "Cold Drinks"
      : draft.category === "frozen"
        ? "Frozen"
        : draft.category === "fresh"
          ? "Fresh"
          : "";

  if (draft.price === undefined) {
    const knownParts: string[] = [];
    if (draft.stock !== undefined) knownParts.push(`stock ${draft.stock}`);
    if (prettyCat) knownParts.push(`${prettyCat} category`);
    const suffix = knownParts.length > 0 ? ` (${knownParts.join(", ")})` : "";
    return {
      missingField: "price",
      promptReply: prettyCat
        ? `Got it — **${prodName}** in **${prettyCat}**! What selling price should I set?`
        : `Got it! What selling price should I set for **${prodName}**?`,
      a2uiMessages: buildQuickPickA2uiCard({
        surfaceId,
        kicker: "PRICE",
        title: "Choose selling price",
        subtitle: `What price should ${prodName} be sold at?`,
        options: [
          { label: "₹20", value: "20" },
          { label: "₹50", value: "50" },
          { label: "Custom", value: "custom" },
        ],
        defaultValue: "20",
        actionName: "choose_price",
        customMode: "currency",
        customPlaceholder: "Enter price in ₹...",
        sendTemplate: `Add ${prodName} at ₹{choice}${suffix}`,
        extraContext: {
          productName: prodName,
          ...(draft.stock !== undefined ? { stock: draft.stock } : {}),
          ...(draft.category ? { category: draft.category } : {}),
        },
      }),
    };
  }

  if (draft.stock === undefined) {
    const catSuffix = prettyCat ? ` (${prettyCat} category)` : "";
    return {
      missingField: "stock",
      promptReply: `Got it! How much initial stock should **${prodName}** start with?`,
      a2uiMessages: buildQuickPickA2uiCard({
        surfaceId,
        kicker: "INITIAL STOCK",
        title: "Choose stock quantity",
        subtitle: `Starting stock for ${prodName}?`,
        options: [
          { label: "+25 units", value: "25" },
          { label: "+50 units", value: "50" },
          { label: "Custom", value: "custom" },
        ],
        defaultValue: "25",
        actionName: "choose_stock",
        customMode: "units",
        customPlaceholder: "Enter custom stock...",
        sendTemplate: `Add ${prodName} ₹${draft.price} with {choice} stock${catSuffix}`,
        extraContext: {
          productName: prodName,
          intent: "initial_stock",
          price: draft.price,
          ...(draft.category ? { category: draft.category } : {}),
        },
      }),
    };
  }

  return {
    missingField: "category",
    promptReply: `Got it! Which category should **${prodName}** be placed in?`,
    a2uiMessages: buildQuickPickA2uiCard({
      surfaceId,
      kicker: "CATEGORY",
      title: "Choose category",
      subtitle: `Which section should ${prodName} (₹${draft.price}, stock ${draft.stock}) go in?`,
      options: [
        { label: "Fresh", value: "fresh" },
        { label: "Frozen", value: "frozen" },
        { label: "Cold Drinks", value: "cold drinks" },
      ],
      defaultValue: "fresh",
      actionName: "choose_category",
      extraContext: {
        productName: prodName,
        price: draft.price,
        stock: draft.stock,
        category: { path: "/choice" },
      },
    }),
  };
}

function extractListOptionsFromReply(replyText: string): QuickPickOptionSpec[] {
  const lines = String(replyText || "").split(/\r?\n/);
  const found: QuickPickOptionSpec[] = [];
  const seen = new Set<string>();

  for (const rawLine of lines) {
    const line = rawLine.trim();
    // Match numbered or bulleted items: "1. **Chicken Momo** — Popular snack" or "- Paneer Roll: ₹60"
    const m = line.match(
      /^(?:(?:\d{1,2})[.)]|[-*•])\s+(?:\*\*([^*]{2,42})\*\*|([^:—–\-\n?]{2,42}))(?:\s*(?:—|–|-|:)\s*([^\n]{2,60}))?/
    );
    if (!m) continue;
    const rawLabel = (m[1] || m[2] || "").replace(/\*\*/g, "").trim();
    if (!rawLabel || rawLabel.length < 2 || rawLabel.length > 42) continue;
    // Skip lines that are actually questions ("1. What is the price of Duck?")
    if (
      rawLabel.endsWith("?") ||
      /^(?:what|which|how|when|where|why|do|does|did|is|are|can|would|should|please|note|tip)\b/i.test(
        rawLabel
      )
    ) {
      continue;
    }
    const key = rawLabel.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const rawHint = (m[3] || "").replace(/\*\*/g, "").trim();
    const shortHint =
      rawHint && rawHint.length <= 28 && !rawHint.includes("?") ? rawHint : undefined;

    found.push({
      label: rawLabel,
      value: rawLabel,
      ...(shortHint ? { hint: shortHint } : {}),
    });
  }

  return found;
}

/**
 * Deterministic client-side quick-pick synthesizer:
 * When Buzz AI asks a clarifying question (category, price, stock, expense category) OR offers
 * numbered/bulleted choices/recommendations without emitting an ```a2ui``` block, synthesizes
 * ONE ultra-clean max-3-option A2UI card so the user gets tap-to-confirm UX immediately.
 */
export function synthesizeA2uiQuickPickFromReply(
  replyText: string,
  lastUserPrompt: string,
  storeContext?: A2uiStoreContextLike,
  surfaceId: string = "buzz_quick_pick",
  recentUserMessages: readonly string[] = []
): A2uiEnvelope[] | undefined {
  const reply = String(replyText || "").trim();
  if (!reply) return undefined;

  const rLower = reply.toLowerCase();
  const pLower = String(lastUserPrompt || "").toLowerCase();
  const recentLower = recentUserMessages.slice(-6).join(" ").toLowerCase();

  // Never synthesize on refusals, errors, pure analytics, or read-only lookup queries without write intent
  if (
    /\b(access\s+denied|cannot\s+change\s+role|not\s+authorized|permission\s+denied|sorry,?\s+i\s+can'?t)\b/i.test(
      rLower
    )
  ) {
    return undefined;
  }

  const hasWriteIntentInPrompt =
    /\b(add|create|new|restock|refill|update|set|change|edit|adjust|increase|decrease|reduce|delete|remove|suggest|recommend|which\s+(?:product|item|snack|drink)s?\s+(?:should|can)\s+i\s+add)\b/i.test(
      pLower
    );
  const isReadOnlyLookupPrompt =
    !hasWriteIntentInPrompt &&
    /\b(which|what|show|list|check|tell\s+me|find|how\s+many|any|who)\b[^?\n]{0,80}\b(low\s+(?:on\s+)?stock|out\s+of\s+stock|stock|inventory|available|remaining|left|udhar|udhaar|credit|baki|sales?|revenue|profit|bills?|expenses?)\b/i.test(
      pLower
    );
  if (isReadOnlyLookupPrompt) {
    return undefined;
  }

  const hint = extractProductHintFromContext(
    reply,
    lastUserPrompt,
    storeContext,
    recentUserMessages
  );
  const hasQuestion = reply.includes("?");
  const asksForInput =
    hasQuestion ||
    /\b(?:please\s+(?:specify|provide|enter|tell\s+me|choose|select|pick)|let\s+me\s+know|need\s+to\s+know)\b/i.test(
      rLower
    );

  // 1. Category quick-pick (strictly 3 options: Fresh / Frozen / Cold Drinks, NO Custom)
  const isExpenseContext = /\b(?:expense|borrow|borrowed|due|udhar|udhaar|other\s*costs?)\b/i.test(
    `${rLower} ${pLower}`
  );
  const asksProductCategory =
    asksForInput &&
    !isExpenseContext &&
    (/\b(?:which|what|choose|select|pick|specify|provide)\b[^?\n]{0,45}\b(?:category|section)\b/i.test(
      reply
    ) ||
      /\b(?:category|section)\b[^?\n]{0,45}(?:\?|belong|go\s+in|placed\s+in)/i.test(reply) ||
      /(?:ক্যাটাগরি|বিভাগ|कैटेगरी|श्रेणी)/i.test(reply));

  if (asksProductCategory) {
    return buildQuickPickA2uiCard({
      surfaceId,
      kicker: "CATEGORY",
      title: "Choose category",
      subtitle: hint.name
        ? `Which section should ${hint.name} go in?`
        : "Which section should this product go in?",
      options: [
        { label: "Fresh", value: "fresh" },
        { label: "Frozen", value: "frozen" },
        { label: "Cold Drinks", value: "cold drinks" },
      ],
      defaultValue: "fresh",
      actionName: "choose_category",
      extraContext: {
        category: { path: "/choice" },
        ...(hint.name ? { productName: hint.name } : {}),
        ...(hint.price !== undefined ? { price: hint.price } : {}),
        ...(hint.stock !== undefined ? { stock: hint.stock } : {}),
      },
    });
  }

  // 2. Price quick-pick (max 3 options: ₹20, ₹50, Custom)
  const asksPrice =
    asksForInput &&
    (/\b(?:what|which|how\s+much|could\s+you|can\s+you|please|tell\s+me|specify|provide|enter|set|choose)\b[^?\n]{0,45}\b(?:selling\s+price|unit\s+price|price|priced|rate|mrp)\b/i.test(
      rLower
    ) ||
      /\bhow\s+much\b[^?\n]{0,30}\b(?:cost|charge|sell\b[^?\n]{0,20}\bfor)\b/i.test(rLower) ||
      /(?:দাম\s*কত|কত\s*দাম|মূল্য\s*কত|कीमत|प्राइस)/i.test(reply)) &&
    !/\b(?:how\s+much\s+(?:revenue|sales?|profit|did\s+we\s+(?:make|earn|sell))|total\s+(?:sales?|revenue|expense|cost|bill))\b/i.test(
      rLower
    );

  if (asksPrice) {
    return buildQuickPickA2uiCard({
      surfaceId,
      kicker: "PRICE",
      title: "Choose selling price",
      subtitle: hint.name
        ? `What price should ${hint.name} be sold at?`
        : "What selling price would you like to set?",
      options: [
        { label: "₹20", value: "20" },
        { label: "₹50", value: "50" },
        { label: "Custom", value: "custom" },
      ],
      defaultValue: "20",
      actionName: "choose_price",
      customMode: "currency",
      customPlaceholder: "Enter price in ₹...",
      extraContext: {
        price: { path: "/choice" },
        ...(hint.name ? { productName: hint.name } : {}),
        ...(hint.stock !== undefined ? { stock: hint.stock } : {}),
      },
    });
  }

  // 3. Stock / quantity quick-pick (max 3 options: +25 units, +50 units, Custom)
  const asksStockQty =
    asksForInput &&
    (/\b(?:how\s+many\s+(?:units?|pcs?|pieces?|stock|more|do\s+you\s+have)|how\s+much\s+(?:initial\s+|starting\s+|opening\s+)?stock)\b/i.test(
      rLower
    ) ||
      /\b(?:what|which|enter|specify|provide|set|choose|tell\s+me)\b[^?\n]{0,45}\b(?:initial\s+|starting\s+|opening\s+|new\s+)?(?:stock(?:\s+quantity|\s+count|\s+level)?|quantity|qty|units?)\b/i.test(
        rLower
      ) ||
      /\b(?:initial|starting|opening)\s+(?:stock|quantity|qty)\b[^?\n]{0,35}\b(?:should|would|will|to\s+(?:add|restock|set|start)|for\s+)/i.test(
        rLower
      ) ||
      /\b(?:stock|quantity|qty)\b[^?\n]{0,35}\b(?:should|would|will|to\s+(?:add|restock|set|start))\b/i.test(
        rLower
      ) ||
      /\b(?:restock|refill)\b[^?\n]{0,30}\b(?:amount|quantity|qty|units?|stock|many)\b/i.test(
        rLower
      ) ||
      /(?:স্টক|পরিমাণ|কত\s*(?:টা|টি|পিস|ইউনিট)|स्टॉक|मात्रा)/i.test(reply)) &&
    !/\b(?:how\s+many\s+(?:bills?|orders?|sales?|customers?|products?|items?\s+(?:are|do\s+we\s+have))|current\s+stock\s+is|stock\s+is\s+currently|left\s+in\s+stock|low\s+stock|out\s+of\s+stock)\b/i.test(
      rLower
    );

  if (asksStockQty) {
    const isInitialStock =
      /\b(?:initial|starting|opening)\s+stock\b/i.test(rLower) ||
      /\badd\s+(?:a\s+)?(?:new\s+)?product\b/i.test(`${pLower} ${recentLower}`);
    return buildQuickPickA2uiCard({
      surfaceId,
      kicker: isInitialStock ? "INITIAL STOCK" : "RESTOCK",
      title: "Choose stock quantity",
      subtitle: hint.name
        ? isInitialStock
          ? `Starting stock for ${hint.name}?`
          : `How many units to add to ${hint.name}?`
        : "How many units would you like to add?",
      options: [
        { label: "+25 units", value: "25" },
        { label: "+50 units", value: "50" },
        { label: "Custom", value: "custom" },
      ],
      defaultValue: "25",
      actionName: "choose_stock",
      customMode: "units",
      customPlaceholder: "Enter custom quantity...",
      extraContext: {
        intent: isInitialStock ? "initial_stock" : "restock",
        quantity: { path: "/choice" },
        ...(hint.name ? { productName: hint.name } : {}),
        ...(hint.price !== undefined ? { price: hint.price } : {}),
      },
    });
  }

  // 4. Expense category quick-pick (max 3 options: Expense / Borrow / Due)
  const asksExpenseCategory =
    asksForInput &&
    /\b(?:category|type)\b[^?\n]{0,45}(?:\?|should|use|under)/i.test(reply) &&
    isExpenseContext;

  if (asksExpenseCategory) {
    return buildQuickPickA2uiCard({
      surfaceId,
      kicker: "OTHER COSTS",
      title: "Choose category",
      subtitle: "How should this entry be categorized?",
      options: [
        { label: "Expense", value: "expense" },
        { label: "Borrow", value: "borrow" },
        { label: "Due", value: "due" },
      ],
      defaultValue: "expense",
      actionName: "choose_expense_category",
      extraContext: {
        category: { path: "/choice" },
      },
    });
  }

  // 5. General AI recommendation / selection lists (e.g. "Which product should I add?" -> AI lists 3-5 items)
  const invitesUserChoice =
    /\b(?:which\s+(?:one|product|item|option)|would\s+you\s+like\s+to\s+(?:add|pick|choose|restock|try|select)|let\s+me\s+know\s+which|pick\s+one|choose\s+(?:one|from)|want\s+me\s+to\s+add)\b/i.test(
      rLower
    ) ||
    /\b(?:which\s+(?:product|item|snack|drink)s?\s+(?:should|can)\s+i\s+(?:add|sell|stock)|suggest\s+(?:some\s+)?(?:products?|items?|snacks?|drinks?)|recommend\s+(?:some\s+)?(?:products?|items?))\b/i.test(
      pLower
    );

  if (invitesUserChoice) {
    const extractedItems = extractListOptionsFromReply(reply);
    if (extractedItems.length >= 2) {
      if (isProductCategoryPickerOptions(extractedItems, `${pLower} ${rLower}`)) {
        return buildQuickPickA2uiCard({
          surfaceId,
          kicker: "CATEGORY",
          title: "Choose category",
          subtitle: hint.name
            ? `Which section should ${hint.name} go in?`
            : "Which section should this product go in?",
          options: canonicalizeProductCategoryOptions(),
          defaultValue: "fresh",
          actionName: "choose_category",
          extraContext: {
            category: { path: "/choice" },
            ...(hint.name ? { productName: hint.name } : {}),
            ...(hint.price !== undefined ? { price: hint.price } : {}),
            ...(hint.stock !== undefined ? { stock: hint.stock } : {}),
          },
        });
      }

      const wantsToAdd =
        /\b(?:add|new\s+product|sell|introduce|menu|catalog)\b/i.test(`${pLower} ${rLower}`);
      const wantsToRestock =
        !wantsToAdd && /\b(?:restock|low\s+stock|out\s+of\s+stock|refill)\b/i.test(`${pLower} ${rLower}`);

      const topTwo = extractedItems.slice(0, 2);
      const options: QuickPickOptionSpec[] =
        extractedItems.length === 2 && !wantsToAdd
          ? topTwo
          : [
              ...topTwo,
              {
                label: "Custom",
                value: "custom",
                hint: wantsToAdd ? "Type your own" : undefined,
              },
            ];

      return buildQuickPickA2uiCard({
        surfaceId,
        kicker: wantsToAdd ? "SUGGESTIONS" : wantsToRestock ? "RESTOCK" : "CHOOSE OPTION",
        title: wantsToAdd
          ? "Pick a product to add"
          : wantsToRestock
            ? "Pick an item to restock"
            : "Choose an option",
        subtitle: wantsToAdd
          ? "Select one to start adding, or type your own"
          : wantsToRestock
            ? "Which product would you like to restock?"
            : "Pick one to continue",
        options,
        defaultValue: options[0].value,
        actionName: "pick_option",
        customMode: "text",
        customPlaceholder: wantsToAdd ? "Type a product name..." : "Type your choice...",
        sendTemplate: wantsToAdd
          ? "Add {choice}"
          : wantsToRestock
            ? "Restock {choice}"
            : "{choice}",
      });
    }
  }

  return undefined;
}
