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
    | "DELETE_EXPENSE";
  [key: string]: unknown;
}

export const BUZZ_A2UI_CATALOG_ID =
  "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";

export const BUZZ_A2UI_PROTOCOL_VERSION = "v0.9" as const;

export const MAX_A2UI_PRODUCT_STOCK = 10000;
export const MAX_A2UI_BILL_AMOUNT = 10000;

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
 * Returns true if an object looks like an A2UI v0.9 (or shorthand) envelope.
 */
export function isA2uiEnvelope(candidate: unknown): boolean {
  if (!isPlainRecord(candidate)) return false;
  for (const key of A2UI_ENVELOPE_KEYS) {
    if (key in candidate && isPlainRecord(candidate[key])) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a raw JSON string/snippet represents A2UI wire content rather than a legacy POS action.
 */
export function looksLikeA2uiJsonText(text: string): boolean {
  const s = String(text || "");
  return /"(?:createSurface|updateComponents|updateDataModel|deleteSurface|surfaceUpdate|beginRendering|dataModelUpdate)"\s*:/i.test(
    s
  );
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

/**
 * Normalizes any mix of strict A2UI v0.9 messages and compact LLM shorthand into
 * 100% schema-valid v0.9 A2UI wire envelopes safe for `@a2ui/web_core`'s `MessageProcessor`.
 */
export function normalizeA2uiEnvelopes(
  rawEnvelopes: readonly unknown[],
  fallbackSurfaceId: string = "buzz_surface"
): A2uiEnvelope[] {
  if (!Array.isArray(rawEnvelopes) || rawEnvelopes.length === 0) return [];

  const normalized: A2uiEnvelope[] = [];
  const createdSurfaces = new Set<string>();
  const customRootAliasBySurface = new Map<string, string>();
  let primarySurfaceId: string | null = null;
  let syntheticCounter = 0;
  const nextId = (prefix: string) => `__buzz_${prefix}_${++syntheticCounter}`;

  const acceptSurfaceId = (candidateId: string): string | null => {
    const clean = String(candidateId || fallbackSurfaceId).trim() || fallbackSurfaceId;
    if (!primarySurfaceId) {
      primarySurfaceId = clean;
      return clean;
    }
    // Enforce strictly ONE active A2UI card/surface per assistant message
    return clean === primarySurfaceId ? clean : null;
  };

  const ensureSurfaceCreated = (surfaceId: string) => {
    if (!createdSurfaces.has(surfaceId)) {
      createdSurfaces.add(surfaceId);
      normalized.push({
        version: BUZZ_A2UI_PROTOCOL_VERSION,
        createSurface: {
          surfaceId,
          catalogId: BUZZ_A2UI_CATALOG_ID,
        },
      });
    }
  };

  for (const rawItem of rawEnvelopes) {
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
                  return {
                    label: normalizeDynamicString(opt.label ?? val, val),
                    value: val,
                  };
                }
                return null;
              })
              .filter(Boolean) as Array<{ label: unknown; value: string }>;

            // Cap to max 3 options, preserving any "Custom" option as the 3rd item
            let options = mappedOptions;
            if (mappedOptions.length > 3) {
              const customIdx = mappedOptions.findIndex((o) => {
                const v = String(o.value || "").trim().toLowerCase();
                const l = typeof o.label === "string" ? o.label.trim().toLowerCase() : "";
                return v === "custom" || l === "custom" || l.startsWith("custom ");
              });
              options =
                customIdx >= 3
                  ? [...mappedOptions.slice(0, 2), mappedOptions[customIdx]]
                  : mappedOptions.slice(0, 3);
            }

            const rawValue =
              propsSrc.value ??
              propsSrc.selections ??
              (typeof propsSrc.bind === "string"
                ? { path: normalizeDataPath(propsSrc.bind) }
                : []);

            const rawVariant = String(propsSrc.variant || "").trim();
            const variant =
              compType === "Select" || rawVariant === "mutuallyExclusive" || rawVariant === "single"
                ? "mutuallyExclusive"
                : "multipleSelection";

            const displayStyle =
              propsSrc.displayStyle === "chips" || compType === "Select" ? "chips" : "checkbox";

            const pickerObj: Record<string, unknown> = {
              id,
              component: "ChoicePicker",
              options,
              value: normalizeDynamicStringList(rawValue),
              variant,
              displayStyle,
              ...(typeof propsSrc.filterable === "boolean"
                ? { filterable: propsSrc.filterable }
                : {}),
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
              outComponents.push({
                id,
                component: "Modal",
                trigger: triggerId,
                content: contentId,
                ...commonWeight,
              });
            }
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
            const url = normalizeDynamicString(propsSrc.url ?? propsSrc.src ?? "");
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

      if (outComponents.length > 0) {
        normalized.push({
          version: BUZZ_A2UI_PROTOCOL_VERSION,
          updateComponents: {
            surfaceId,
            components: outComponents,
          },
        });
      }
    }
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
  maxBytes: number = 32000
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
]);

/**
 * Classifies and validates an A2UI `onAction` callback event with full Buzz POS security guards:
 * - Never permits role promotion/demotion via A2UI.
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

  // 2. Hard block any role modification / privilege escalation attempt
  const serializedAll = `${rawName} ${JSON.stringify(ctx)}`;
  if (
    ROLE_MUTATION_ACTION_REGEX.test(normalizedName) ||
    /\b(?:make|promote|demote|grant|revoke|remove|change|set|update)\b[^.\n]{0,60}\b(?:admin|administrator|role|super\s*admin|owner|privilege)\b/i.test(
      serializedAll
    ) ||
    String(ctx.type || ctx.actionType || "").toUpperCase() === "UPDATE_ROLE"
  ) {
    return {
      kind: "blocked",
      reason:
        "Security policy: User roles and Admin permissions can only be changed manually inside Admin Settings.",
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

  // 3. Detect direct POS store mutations (skipped when sendAsMessage is true so quick-pick
  // cards auto-send a natural message to Buzz AI instead of mutating silently)
  const forceSendAsMessage = ctx.sendAsMessage === true;
  const ctxActionType = firstString(ctx, ["actionType", "type"]).toLowerCase().replace(/[\s-]+/g, "_");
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
    (forceSendAsMessage &&
      (normalizedName === "submit_restock" ||
        normalizedName === "update_stock" ||
        normalizedName === "add_stock" ||
        normalizedName === "restock"));

  if (isStockPick) {
    const qtyNum = firstNumber(ctx, [
      "quantity",
      "quantityChange",
      "qty",
      "units",
      "stock",
      "amount",
      "choice",
      "selection",
      "value",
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
    .filter(([k]) => k !== "sendAsMessage" && k !== "intent")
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
  storeContext?: A2uiStoreContextLike
): { name: string; price?: number; stock?: number } {
  const prompt = String(lastUserPrompt || "").trim();
  const reply = String(replyText || "").trim();
  const combined = `${prompt}\n${reply}`;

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
    const nameFromPrompt =
      prompt.match(
        /\b(?:add|create|new|restock|refill|update(?:\s+stock\s+(?:of|for))?|put)\s+(?:(?:a|an|the|new)\s+)*(?:product|item)?\s*["']?([A-Za-z0-9\u0980-\u09FF\u0900-\u097F][A-Za-z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,36}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|units?|category|in|₹|rs\.?|,|$)|\d|$))/i
      ) ||
      reply.match(/(?:price\s+of|stock\s+(?:for|of)|should|place|add)\s+\*?\*?([A-Z][A-Za-z0-9\s.&'-]{1,32}?)\*?\*?(?:\?|\s+(?:go|be|in|to|at|with))/);
    if (nameFromPrompt && nameFromPrompt[1]) {
      const candidate = nameFromPrompt[1]
        .replace(/^(?:a|an|the|new|product|item|stock|more|some)\s+/i, "")
        .replace(/\s+(?:price|stock|qty|units?)$/i, "")
        .trim();
      if (
        candidate.length >= 2 &&
        !/^(?:this|that|it|product|item|stock|category|fresh|frozen|cold\s*drinks?|price|quantity)$/i.test(
          candidate
        )
      ) {
        name = candidate;
      }
    }
  }

  const priceMatch =
    prompt.match(/(?:₹|rs\.?\s*)(\d+(?:\.\d+)?)/i) ||
    prompt.match(/(?:price|rate|mrp)\s*(?:is|of|=|:)?\s*₹?\s*(\d+(?:\.\d+)?)/i);
  const price = priceMatch ? Number(priceMatch[1]) : undefined;

  const stockMatch =
    prompt.match(/(?:stock|qty|quantity)\s*(?:is|of|=|:)?\s*(\d+)/i) ||
    prompt.match(/(\d+)\s*(?:units?|pcs?|pieces?|stock)/i);
  const stock = stockMatch ? Math.round(Number(stockMatch[1])) : undefined;

  return {
    name,
    ...(price && Number.isFinite(price) && price > 0 ? { price } : {}),
    ...(stock !== undefined && Number.isFinite(stock) && stock >= 0 ? { stock } : {}),
  };
}

/**
 * Deterministic client-side quick-pick synthesizer:
 * When Buzz AI asks a clarifying question for category, stock quantity, or expense category
 * without emitting an ```a2ui``` block (e.g., before an edge worker redeploy or when the model
 * writes plain text questions), synthesizes ONE ultra-clean 3-option A2UI card so the user
 * gets tap-to-confirm UX immediately.
 */
export function synthesizeA2uiQuickPickFromReply(
  replyText: string,
  lastUserPrompt: string,
  storeContext?: A2uiStoreContextLike,
  surfaceId: string = "buzz_quick_pick"
): A2uiEnvelope[] | undefined {
  const reply = String(replyText || "").trim();
  if (!reply || !reply.includes("?")) return undefined;

  const rLower = reply.toLowerCase();
  const pLower = String(lastUserPrompt || "").toLowerCase();

  // Never synthesize on refusals, errors, or pure analytics summaries
  if (
    /\b(access\s+denied|cannot\s+change\s+role|not\s+authorized|permission\s+denied|sorry,?\s+i\s+can'?t)\b/i.test(
      rLower
    )
  ) {
    return undefined;
  }

  const hint = extractProductHintFromContext(reply, lastUserPrompt, storeContext);

  // 1. Category quick-pick (max 3 options: Fresh / Frozen / Cold Drinks)
  const asksProductCategory =
    (/\b(?:which|what|choose|select|pick)\b[^?\n]{0,45}\bcategory\b/i.test(reply) ||
      /\bcategory\b[^?\n]{0,45}\?/i.test(reply)) &&
    (/\b(?:fresh|frozen|cold\s*drinks?)\b/i.test(rLower) ||
      /\b(?:product|item|add|catalog|section|placed)\b/i.test(`${rLower} ${pLower}`)) &&
    !/\b(?:expense|borrow|due|udhar|udhaar|cost)\b/i.test(rLower);

  if (asksProductCategory) {
    const subtitle = hint.name
      ? `Which section should ${hint.name} go in?`
      : "Which section should this product go in?";
    const actionCtx: Record<string, unknown> = {
      sendAsMessage: true,
      category: { path: "/choice" },
      ...(hint.name ? { productName: hint.name } : {}),
      ...(hint.price !== undefined ? { price: hint.price } : {}),
      ...(hint.stock !== undefined ? { stock: hint.stock } : {}),
    };

    return normalizeA2uiEnvelopes(
      [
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
                kicker: "CATEGORY",
                title: "Choose category",
                subtitle,
                child: "col",
              },
              {
                id: "col",
                component: "Column",
                children: ["picker", "confirm"],
              },
              {
                id: "picker",
                component: "ChoicePicker",
                variant: "mutuallyExclusive",
                options: [
                  { label: "Fresh", value: "fresh" },
                  { label: "Frozen", value: "frozen" },
                  { label: "Cold Drinks", value: "cold drinks" },
                ],
                value: { path: "/choice" },
              },
              { id: "confirm_txt", component: "Text", text: "Confirm" },
              {
                id: "confirm",
                component: "Button",
                child: "confirm_txt",
                variant: "primary",
                fullWidth: true,
                action: {
                  event: {
                    name: "choose_category",
                    context: actionCtx,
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
            value: { choice: ["fresh"] },
          },
        },
      ],
      surfaceId
    );
  }

  // 2. Stock / quantity quick-pick (max 3 options: +25 units, +50 units, Custom)
  const asksStockQty =
    /\b(?:how\s+many\s+(?:units?|pcs?|pieces?|stock|more)|how\s+much\s+stock|(?:what|which)\s+(?:is\s+the\s+)?(?:initial\s+)?(?:stock|quantity|qty)|quantity\s+to\s+(?:add|restock|set)|restock\s+(?:amount|quantity|units?))\b/i.test(
      rLower
    ) &&
    !/\b(?:how\s+many\s+(?:bills?|orders?|sales?|customers?|products?|items?\s+(?:are|do\s+we\s+have)))\b/i.test(
      rLower
    );

  if (asksStockQty) {
    const isInitialStock = /\binitial\s+stock\b/i.test(rLower) || /\badd\s+(?:a\s+)?(?:new\s+)?product\b/i.test(pLower);
    const subtitle = hint.name
      ? isInitialStock
        ? `Starting stock for ${hint.name}?`
        : `How many units to add to ${hint.name}?`
      : "How many units would you like to add?";

    const actionCtx: Record<string, unknown> = {
      sendAsMessage: true,
      intent: isInitialStock ? "initial_stock" : "restock",
      quantity: { path: "/qty" },
      ...(hint.name ? { productName: hint.name } : {}),
      ...(hint.price !== undefined ? { price: hint.price } : {}),
    };

    return normalizeA2uiEnvelopes(
      [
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
                kicker: isInitialStock ? "INITIAL STOCK" : "RESTOCK",
                title: "Choose stock quantity",
                subtitle,
                child: "col",
              },
              {
                id: "col",
                component: "Column",
                children: ["picker", "confirm"],
              },
              {
                id: "picker",
                component: "ChoicePicker",
                variant: "mutuallyExclusive",
                options: [
                  { label: "+25 units", value: "25" },
                  { label: "+50 units", value: "50" },
                  { label: "Custom", value: "custom" },
                ],
                value: { path: "/qty" },
              },
              { id: "confirm_txt", component: "Text", text: "Confirm" },
              {
                id: "confirm",
                component: "Button",
                child: "confirm_txt",
                variant: "primary",
                fullWidth: true,
                action: {
                  event: {
                    name: "choose_stock",
                    context: actionCtx,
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
            value: { qty: ["25"] },
          },
        },
      ],
      surfaceId
    );
  }

  // 3. Expense category quick-pick (max 3 options: Expense / Borrow / Due)
  const asksExpenseCategory =
    /\b(?:category|type)\b[^?\n]{0,45}\?/i.test(reply) &&
    /\b(?:expense|borrow|due|udhar|udhaar)\b/i.test(rLower);

  if (asksExpenseCategory) {
    return normalizeA2uiEnvelopes(
      [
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
                kicker: "OTHER COSTS",
                title: "Choose category",
                subtitle: "How should this entry be categorized?",
                child: "col",
              },
              {
                id: "col",
                component: "Column",
                children: ["picker", "confirm"],
              },
              {
                id: "picker",
                component: "ChoicePicker",
                variant: "mutuallyExclusive",
                options: [
                  { label: "Expense", value: "expense" },
                  { label: "Borrow", value: "borrow" },
                  { label: "Due", value: "due" },
                ],
                value: { path: "/choice" },
              },
              { id: "confirm_txt", component: "Text", text: "Confirm" },
              {
                id: "confirm",
                component: "Button",
                child: "confirm_txt",
                variant: "primary",
                fullWidth: true,
                action: {
                  event: {
                    name: "choose_expense_category",
                    context: {
                      sendAsMessage: true,
                      category: { path: "/choice" },
                    },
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
            value: { choice: ["expense"] },
          },
        },
      ],
      surfaceId
    );
  }

  return undefined;
}
