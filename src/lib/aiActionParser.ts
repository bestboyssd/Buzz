/**
 * Pure, framework-agnostic parser and sanitizer for Buzz AI action payloads
 * and voice transcription text.
 *
 * Guarantees:
 *  1. Raw JSON blocks (fenced ```json / ```action / ``` or bare trailing JSON objects
 *     describing products/expenses/updates) NEVER leak into visible chat bubbles.
 *  2. Loose AI payloads (missing "type", using "quantity"/"qty" instead of "stock",
 *     currency symbols like "₹50" in prices, trailing commas) are reliably converted
 *     into validated structured actions.
 *  3. Past-tense false-success claims ("I have added...") are rewritten to honest
 *     confirmation prompts whenever an unconfirmed action card is attached.
 */

import {
  extractA2uiFromText,
  looksLikeA2uiJsonText,
  type A2uiEnvelope,
} from "./a2uiProtocol";

export const VALID_AI_ACTION_TYPES = new Set([
  "ADD_EXPENSE",
  "DELETE_EXPENSE",
  "ADD_PRODUCT",
  "UPDATE_STOCK",
  "UPDATE_PRICE",
  "DELETE_PRODUCT",
  "UPDATE_BILL",
  "DELETE_BILL",
  "UPDATE_PRODUCT_IMAGE",
  "PURGE_STORE_DATA",
  "ADD_TRANSACTION",
]);

export function parseLooseNumber(val: unknown): number {
  if (typeof val === "number") return Number.isFinite(val) ? val : NaN;
  if (typeof val !== "string") return NaN;
  const cleaned = val
    .replace(/[₹$€£,]/g, "")
    .replace(/\b(?:rs\.?|inr|rupees?|টাকা|रुपये|units?|pcs?|pieces?|qty)\b/gi, "")
    .trim();
  if (!cleaned) return NaN;
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : NaN;
}

export function parseLooseJsonObject(raw: string): Record<string, any> | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
    return null;
  }

  const attempts = [
    trimmed,
    // Strip trailing commas before } or ] and normalize curly quotes
    trimmed
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/,\s*([}\]])/g, "$1"),
  ];

  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "object") {
        return { products: parsed };
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, any>;
      }
    } catch {
      // try next normalization
    }
  }

  return null;
}

function normalizeProductItemFields(item: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...item };
  const nameVal = String(
    item.name ?? item.productName ?? item.product ?? item.item ?? item.title ?? ""
  ).trim();
  if (nameVal) out.name = nameVal;

  const rawPrice =
    item.price ??
    item.sellingPrice ??
    item.unitPrice ??
    item.mrp ??
    item.rate ??
    item.newPrice ??
    item.cost;
  const parsedPrice = parseLooseNumber(rawPrice);
  if (!isNaN(parsedPrice) && parsedPrice > 0) {
    out.price = parsedPrice;
  }

  const rawStock =
    item.stock ??
    item.quantity ??
    item.qty ??
    item.count ??
    item.units ??
    item.initialStock ??
    item.stockQuantity;
  const parsedStock = parseLooseNumber(rawStock);
  if (!isNaN(parsedStock) && parsedStock >= 0) {
    out.stock = Math.round(parsedStock);
  } else if (out.stock === undefined) {
    out.stock = 0;
  }

  return out;
}

export function normalizeActionCandidate(rawObj: any): Record<string, any> | null {
  if (!rawObj || typeof rawObj !== "object") return null;

  // Handle wrapped envelopes like { action: { ... } } or { data: { ... } }
  if (!rawObj.type && rawObj.action && typeof rawObj.action === "object") {
    return normalizeActionCandidate(rawObj.action);
  }

  const obj: Record<string, any> = { ...rawObj };
  const rawType = String(obj.type || obj.actionType || obj.command || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");

  if (rawType) {
    if (
      rawType === "CREATE_PRODUCT" ||
      rawType === "NEW_PRODUCT" ||
      rawType === "ADD_PRODUCTS" ||
      rawType === "ADD_ITEM"
    ) {
      obj.type = "ADD_PRODUCT";
    } else if (rawType === "CREATE_EXPENSE" || rawType === "ADD_COST") {
      obj.type = "ADD_EXPENSE";
    } else if (VALID_AI_ACTION_TYPES.has(rawType)) {
      obj.type = rawType;
    }
  }

  // Infer missing type when AI emits a bare product or expense JSON object
  if (!obj.type) {
    if (Array.isArray(obj.products) && obj.products.length > 0) {
      obj.type = "ADD_PRODUCT";
    } else if (
      (obj.name || obj.productName || obj.product || obj.item) &&
      (obj.price !== undefined ||
        obj.sellingPrice !== undefined ||
        obj.unitPrice !== undefined ||
        obj.mrp !== undefined ||
        obj.rate !== undefined ||
        obj.stock !== undefined ||
        obj.quantity !== undefined ||
        obj.qty !== undefined)
    ) {
      obj.type = "ADD_PRODUCT";
    } else if ((obj.title || obj.description) && obj.amount !== undefined) {
      obj.type = "ADD_EXPENSE";
    } else if (
      (obj.productId || obj.productName) &&
      (obj.newStock !== undefined || obj.quantityChange !== undefined)
    ) {
      obj.type = "UPDATE_STOCK";
    } else if ((obj.productId || obj.productName) && obj.newPrice !== undefined) {
      obj.type = "UPDATE_PRICE";
    } else {
      return null;
    }
  }

  if (!VALID_AI_ACTION_TYPES.has(obj.type)) {
    return null;
  }

  if (obj.type === "ADD_PRODUCT") {
    if (Array.isArray(obj.products) && obj.products.length > 0) {
      obj.products = obj.products
        .filter((it: any) => it && typeof it === "object")
        .map((it: any) => normalizeProductItemFields(it));
      if (obj.products.length > 0) {
        if (!obj.name) obj.name = obj.products.map((p: any) => p.name).filter(Boolean).join(", ");
        if (obj.price === undefined) obj.price = obj.products[0].price;
        if (obj.stock === undefined) obj.stock = obj.products[0].stock ?? 0;
        if (!obj.category && obj.products[0].category) obj.category = obj.products[0].category;
      }
    } else {
      const normalized = normalizeProductItemFields(obj);
      Object.assign(obj, normalized);
    }
  } else if (obj.type === "ADD_EXPENSE") {
    const amt = parseLooseNumber(obj.amount ?? obj.price ?? obj.total);
    if (!isNaN(amt) && amt > 0) obj.amount = amt;
    if (obj.category !== undefined) {
      const c = String(obj.category || "").toLowerCase().trim();
      if (c === "borrow" || c === "borrowed" || c === "loan" || c === "debt" || c === "udhar" || c === "udhaar") {
        obj.category = "borrow";
      } else if (c === "due" || c === "unpaid" || c === "pending") {
        obj.category = "due";
      } else {
        obj.category = "expense";
      }
    }
  } else if (obj.type === "UPDATE_STOCK") {
    const ns = parseLooseNumber(obj.newStock ?? obj.stock ?? obj.quantity);
    if (!isNaN(ns) && ns >= 0) obj.newStock = Math.round(ns);
    const qc = parseLooseNumber(obj.quantityChange ?? obj.delta);
    if (!isNaN(qc)) obj.quantityChange = Math.round(qc);
  } else if (obj.type === "UPDATE_PRICE") {
    const np = parseLooseNumber(obj.newPrice ?? obj.price);
    if (!isNaN(np) && np > 0) obj.newPrice = np;
  }

  return obj;
}

function isLikelyStoreJsonObject(obj: Record<string, any> | null): boolean {
  if (!obj) return false;
  if (normalizeActionCandidate(obj)) return true;
  const keys = Object.keys(obj).map((k) => k.toLowerCase());
  const storeKeys = [
    "type",
    "actiontype",
    "productid",
    "productname",
    "products",
    "quantity",
    "qty",
    "stock",
    "price",
    "sellingprice",
    "newstock",
    "newprice",
    "billid",
    "expenseid",
  ];
  let hits = 0;
  for (const k of keys) {
    if (storeKeys.includes(k)) hits++;
  }
  return hits >= 2 || (keys.includes("name") && hits >= 1);
}

/**
 * Finds and removes bare (unfenced) JSON action/product objects from a reply string.
 */
function stripBalancedBareJsonActions(text: string): {
  cleaned: string;
  extracted: Record<string, any> | null;
} {
  let extracted: Record<string, any> | null = null;
  let result = "";
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (ch === "{" || ch === "[") {
      const openChar = ch;
      const closeChar = ch === "{" ? "}" : "]";
      let depth = 0;
      let inStr = false;
      let esc = false;
      let endIdx = -1;

      for (let j = i; j < text.length; j++) {
        const c = text[j];
        if (inStr) {
          if (esc) {
            esc = false;
          } else if (c === "\\") {
            esc = true;
          } else if (c === '"') {
            inStr = false;
          }
          continue;
        }
        if (c === '"') {
          inStr = true;
        } else if (c === openChar) {
          depth++;
        } else if (c === closeChar) {
          depth--;
          if (depth === 0) {
            endIdx = j;
            break;
          }
        }
      }

      if (endIdx !== -1) {
        const candidateStr = text.slice(i, endIdx + 1);
        if (candidateStr.includes(":") && candidateStr.includes('"')) {
          const parsed = parseLooseJsonObject(candidateStr);
          if (isLikelyStoreJsonObject(parsed)) {
            const normalized = normalizeActionCandidate(parsed);
            if (normalized && !extracted) {
              extracted = normalized;
            }
            i = endIdx + 1;
            continue;
          }
        }
      }
    }
    result += ch;
    i++;
  }

  return { cleaned: result, extracted };
}

/**
 * Parses and strips bracketed pseudo-action syntax that LLMs occasionally emit,
 * e.g. `[ADD_PRODUCT: name="Duck", price=10, stock=10]`, converting it into a
 * normalized action object so raw brackets never leak into chat bubbles.
 */
function stripBracketPseudoActions(text: string): {
  cleaned: string;
  extracted: Record<string, any> | null;
} {
  let extracted: Record<string, any> | null = null;
  const bracketRegex =
    /\[\s*(ADD_PRODUCT|CREATE_PRODUCT|NEW_PRODUCT|ADD_ITEM|UPDATE_STOCK|UPDATE_PRICE|DELETE_PRODUCT|ADD_EXPENSE|CREATE_EXPENSE|DELETE_EXPENSE|UPDATE_BILL|DELETE_BILL|UPDATE_PRODUCT_IMAGE|PURGE_STORE_DATA)\s*:\s*([^\]]+)\]/gi;

  const cleaned = text.replace(bracketRegex, (_full, rawType: string, body: string) => {
    const obj: Record<string, any> = { type: rawType };
    const pairRegex = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^,\]]+))/g;
    let m: RegExpExecArray | null;
    while ((m = pairRegex.exec(body)) !== null) {
      const key = m[1].trim();
      const rawVal = (m[2] ?? m[3] ?? m[4] ?? "").trim();
      if (!key) continue;
      if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) {
        obj[key] = Number(rawVal);
      } else if (/^(?:true|false)$/i.test(rawVal)) {
        obj[key] = rawVal.toLowerCase() === "true";
      } else {
        obj[key] = rawVal;
      }
    }
    const normalized = normalizeActionCandidate(obj);
    if (normalized && !extracted) {
      extracted = normalized;
    }
    return "";
  });

  return { cleaned, extracted };
}

/**
 * Extracts any structured AI action from fenced or unfenced JSON and guarantees
 * zero raw JSON code remains in the displayed message text.
 */
export function extractAndStripAiActions(rawText: string): {
  cleanText: string;
  action: Record<string, any> | null;
  thought: string;
  a2uiMessages?: A2uiEnvelope[];
} {
  const raw = String(rawText || "");
  let thought = "";
  const thoughtMatch = raw.match(/<thought>\s*([\s\S]*?)\s*<\/thought>/i);
  if (thoughtMatch && thoughtMatch[1]) {
    thought = thoughtMatch[1].trim();
  }

  let action: Record<string, any> | null = null;
  let cleaned = raw
    .replace(/<thought>[\s\S]*?<\/thought>/gi, "")
    .replace(/<thought>[\s\S]*$/gi, "");

  // 0. Extract and strip any A2UI blocks BEFORE legacy POS action parsing so A2UI JSON never
  // collides with legacy AssistantAction extraction or leaks into rendered markdown.
  const a2uiExtracted = extractA2uiFromText(cleaned);
  const a2uiMessages = a2uiExtracted.a2uiMessages;
  cleaned = a2uiExtracted.cleanText;

  // 1. Strip fenced ```action / ```json / ``` blocks that contain action or product JSON
  cleaned = cleaned.replace(/```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)\s*```/gi, (fullMatch, inner) => {
    if (looksLikeA2uiJsonText(inner)) {
      return "";
    }
    const parsed = parseLooseJsonObject(inner);
    if (isLikelyStoreJsonObject(parsed)) {
      const normalized = normalizeActionCandidate(parsed);
      if (normalized && !action) {
        action = normalized;
      }
      return "";
    }
    return fullMatch;
  });

  // 2. Strip any unclosed trailing ```action, ```a2ui, or ```json fence (e.g., truncated stream)
  cleaned = cleaned.replace(/```(?:a2ui|a2ui-jsonl|action|json)\s*[\s\S]*$/gi, (fullMatch) => {
    const inner = fullMatch.replace(/^```(?:a2ui|a2ui-jsonl|action|json)\s*/i, "");
    if (!looksLikeA2uiJsonText(inner)) {
      const parsed = parseLooseJsonObject(inner);
      const normalized = normalizeActionCandidate(parsed);
      if (normalized && !action) {
        action = normalized;
      }
    }
    return "";
  });

  // 3. Strip bare/unfenced JSON objects describing actions or products
  const bareRes = stripBalancedBareJsonActions(cleaned);
  cleaned = bareRes.cleaned;
  if (!action && bareRes.extracted) {
    action = bareRes.extracted;
  }

  // 3.5 Strip bracketed pseudo-action tags like [ADD_PRODUCT: name="Duck", price=10, stock=10]
  const bracketRes = stripBracketPseudoActions(cleaned);
  cleaned = bracketRes.cleaned;
  if (!action && bracketRes.extracted) {
    action = bracketRes.extracted;
  }

  // 4. Clean dangling intro lines like "Here is the JSON:" or trailing empty bullets
  cleaned = cleaned
    .replace(/(?:^|\n)\s*(?:here\s+is\s+the\s+(?:json|action(?:\s+block)?)|json\s+code|action\s+json)\s*:?\s*$/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    cleanText: cleaned,
    action,
    thought,
    ...(a2uiMessages.length > 0 ? { a2uiMessages } : {}),
  };
}

/**
 * Strips partial/in-progress JSON, A2UI, or action blocks during live SSE streaming
 * so users never see raw JSON flash on screen while tokens arrive.
 */
export function stripStreamingJsonTail(accumulatedRaw: string): string {
  const { cleanText } = extractAndStripAiActions(accumulatedRaw);
  return cleanText
    .replace(/```(?:a2ui|a2ui-jsonl|action|json)?\s*[\s\S]*$/gi, "")
    .replace(
      /\{\s*"(?:createSurface|updateComponents|updateDataModel|deleteSurface|kicker|options|choices|sendTemplate|confirmLabel|customMode|type|actionType|name|productName|products|title)"[\s\S]*$/gi,
      ""
    )
    .replace(
      /\[\s*(?:ADD_PRODUCT|CREATE_PRODUCT|NEW_PRODUCT|ADD_ITEM|UPDATE_STOCK|UPDATE_PRICE|DELETE_PRODUCT|ADD_EXPENSE|CREATE_EXPENSE|DELETE_EXPENSE|UPDATE_BILL|DELETE_BILL|UPDATE_PRODUCT_IMAGE|PURGE_STORE_DATA)\s*:[\s\S]*$/gi,
      ""
    )
    .trim();
}

/**
 * Deterministic fallback for ADD_PRODUCT when a user explicitly commands adding a product
 * (with name, price, and optional stock/quantity) and the model omits the action block.
 */
export function inferAddProductFromTurn(
  rawPrompt: string,
  replyText: string = ""
): Record<string, any> | null {
  const prompt = String(rawPrompt || "").trim();
  const combined = `${prompt}\n${String(replyText || "")}`;
  const pLower = prompt.toLowerCase();

  const looksLikeAddProduct =
    /\b(?:add|create|new|register|insert)\s+(?:(?:a|an|the|new)\s+)*(?:product|item)\b/i.test(pLower) ||
    /\b(?:product|item)\s+(?:add|create)\b/i.test(pLower) ||
    /(?:প্রোডাক্ট|পণ্য|আইটেম)\s*(?:অ্যাড|যোগ|বানাও|করো)/i.test(prompt) ||
    /(?:অ্যাড|যোগ)\s*(?:করো|করুন)?\s*(?:প্রোডাক্ট|পণ্য|আইটেম)/i.test(prompt) ||
    /(?:प्रोडक्ट|आइटम)\s*(?:ऐड|जोड़|बनाओ)/i.test(prompt);

  if (!looksLikeAddProduct) return null;

  // Avoid firing if prompt is clearly asking about adding stock to an existing item
  if (/\b(?:add|increase)\s+\d+\s*(?:stock|units?|qty|quantity)\b/i.test(pLower) && !/\b(?:price|rs\.?|₹|rate|mrp|দাম|कीमत)\b/i.test(pLower)) {
    return null;
  }

  // Extract price
  const priceMatch =
    prompt.match(/(?:price|rate|mrp|cost|dam|দাম|कीमत)\s*(?:is|of|=|:|₹|rs\.?)?\s*₹?\s*(\d+(?:\.\d+)?)/i) ||
    prompt.match(/(?:₹|rs\.?\s*)(\d+(?:\.\d+)?)/i) ||
    prompt.match(/(\d+(?:\.\d+)?)\s*(?:rupees?|rs\.?|taka|টাকা|रुपये)/i) ||
    replyText.match(/(?:price|rate)\s*(?:is|:|of)?\s*₹\s*(\d+(?:\.\d+)?)/i);

  if (!priceMatch) return null;
  const price = Number(priceMatch[1]);
  if (!Number.isFinite(price) || price <= 0) return null;

  // Extract stock / quantity (default 0 if omitted)
  const stockMatch =
    prompt.match(/(?:stock|quantity|qty|units?|pcs?|pieces?|স্টক|পরিমাণ|स्टॉक)\s*(?:is|of|=|:)?\s*(\d+)/i) ||
    prompt.match(/(\d+)\s*(?:stock|units?|pcs?|pieces?|টা|টি|পিস)/i) ||
    replyText.match(/(?:stock|quantity|qty)\s*(?:is|:|of)?\s*(\d+)/i);
  const stock = stockMatch ? Math.max(0, parseInt(stockMatch[1], 10) || 0) : 0;

  // Extract product name
  let rawName = "";
  const explicitNameMatch =
    prompt.match(/(?:name|called|named)\s*(?:is|:|=)?\s*["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|category|₹|rs\.?|,|$)))/i) ||
    prompt.match(/(?:add|create)\s+(?:(?:a|an|the|new)\s+)*(?:product|item)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|category|₹|rs\.?|,|$)))/i);

  if (explicitNameMatch && explicitNameMatch[1]) {
    rawName = explicitNameMatch[1].trim();
  } else {
    const boldReplyName = replyText.match(/\*\*([^*]{2,45})\*\*/);
    if (boldReplyName && boldReplyName[1] && !/^(?:price|stock|category|fresh|frozen|cold drinks|confirm)$/i.test(boldReplyName[1].trim())) {
      rawName = boldReplyName[1].trim();
    }
  }

  rawName = rawName
    .replace(/^(?:a|an|the|new|product|item|named|called)\s+/i, "")
    .replace(/\s+(?:with|at|for|of|in)$/i, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim();

  if (!rawName || rawName.length < 2) return null;

  const catMatch = combined.match(/\b(cold\s*drinks?|frozen|fresh)\b/i);
  const rawCategory = catMatch ? catMatch[1].toLowerCase() : undefined;

  return {
    type: "ADD_PRODUCT",
    name: rawName,
    price,
    stock,
    ...(rawCategory ? { category: rawCategory } : {}),
  };
}

/**
 * Deterministic multi-turn fallback for ADD_PRODUCT:
 * When the user starts adding a new product ("Add a new product called cat.") and provides
 * price, stock, and category across subsequent turns (e.g. via A2UI quick-pick cards or chat),
 * synthesizes the complete ADD_PRODUCT action as soon as ALL 4 fields (name, price, stock, category)
 * are present — even if the LLM forgot to emit the ```action``` block on the final turn.
 */
export function inferAddProductFromConversation(
  rawPrompt: string,
  replyText: string = "",
  conversationHistory: ReadonlyArray<{ role?: string; content?: string }> = [],
  existingProductNames: readonly string[] = []
): Record<string, any> | null {
  const currentPrompt = String(rawPrompt || "").trim();
  if (!currentPrompt) return null;

  const pLower = currentPrompt.toLowerCase();
  // Never fire if the user clearly moved on to a completely unrelated store query/action
  if (
    /\b(?:how\s+much\s+(?:sales?|revenue|profit)|today'?s?\s+(?:sales?|revenue|bills?)|delete|remove|purge|void|expense|borrow|udhar|udhaar|show\s+(?:bills?|sales?|expenses?|catalog|inventory)|who\s+is|list\s+all)\b/i.test(
      pLower
    ) &&
    !/\b(?:not\s+added|add\s+it|create\s+it|all\s+the\s+details)\b/i.test(pLower)
  ) {
    return null;
  }

  const turns = [
    ...(Array.isArray(conversationHistory) ? conversationHistory.slice(-10) : []).map((t) => ({
      role: t?.role === "assistant" ? "assistant" : "user",
      content: String(t?.content || "").trim(),
    })),
    { role: "user", content: currentPrompt },
  ].filter((t) => t.content.length > 0);

  if (turns.length < 2) return null;

  const addIntentRegex =
    /\b(?:add|create|new|register|insert)\s+(?:(?:a|an|the|new)\s+)*(?:product|item)\b|\b(?:product|item)\s+(?:add|create)\b|\bas\s+a\s+new\s+(?:product|item)\b|(?:প্রোডাক্ট|পণ্য|আইটেম)\s*(?:অ্যাড|যোগ|বানাও|করো)|(?:প্রোডাক্ট|পণ্য|আইটেম)\s*(?:ऐड|जोड़|बनाओ)/i;

  // Walk backwards to find the most recent ADD_PRODUCT kickoff turn (stop if an earlier assistant turn already completed an action or user started a different delete/expense command)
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
    if (t.role === "user" && addIntentRegex.test(t.content)) {
      startIdx = i;
      break;
    }
  }

  if (startIdx === -1) return null;

  const slice = turns.slice(startIdx);
  const startPrompt = slice[0].content;

  // Extract product name from kickoff turn (or from subsequent "Set price/stock of <name>" / "Put <name> in ..." turns)
  let rawName = "";
  const extractNameFromText = (text: string): string => {
    const m =
      text.match(
        /\b(?:called|named)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|category|in|as|₹|rs\.?)|[.!?,;]|$))/i
      ) ||
      text.match(
        /\b(?:add|create)\s+(?:(?:a|an|the|new)\s+)*(?:product|item)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)(?=["']?(?:\s+(?:with|at|for|price|rate|mrp|stock|qty|quantity|category|in|as|₹|rs\.?)|[.!?,;]|$))/i
      ) ||
      text.match(
        /\badd\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,45}?)\s+as\s+a\s+new\s+(?:product|item)\b/i
      ) ||
      text.match(
        /\b(?:set\s+(?:price|stock)\s+of|put)\s+["']?([a-zA-Z0-9\u0980-\u09FF\u0900-\u097F][a-zA-Z0-9\u0980-\u09FF\u0900-\u097F\s.&'-]{0,40}?)(?=["']?\s+(?:to|in)\b)/i
      );
    if (!m || !m[1]) return "";
    return m[1]
      .replace(/^(?:a|an|the|new|product|item|named|called)\s+/i, "")
      .replace(/\s+(?:with|at|for|of|in|as)$/i, "")
      .replace(/[.!?,;:]+$/g, "")
      .trim();
  };

  rawName = extractNameFromText(startPrompt);
  if (!rawName) {
    for (let i = 1; i < slice.length; i++) {
      if (slice[i].role === "user") {
        const candidate = extractNameFromText(slice[i].content);
        if (candidate) {
          rawName = candidate;
          break;
        }
      }
    }
  }
  if (!rawName || rawName.length < 2) return null;

  // Do not synthesize ADD_PRODUCT if this exact product already exists in the live catalog
  const lowerName = rawName.toLowerCase();
  if (
    existingProductNames.some(
      (existing) => String(existing || "").trim().toLowerCase() === lowerName
    )
  ) {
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

  // Only fire when EVERY required field (name, price, stock, category) was explicitly provided by the user
  if (
    price === undefined ||
    !Number.isFinite(price) ||
    price <= 0 ||
    stock === undefined ||
    !Number.isFinite(stock) ||
    stock < 0 ||
    !category
  ) {
    return null;
  }

  // Ensure the current turn is actually participating in / nudging this product creation
  const currentParticipates =
    pLower.includes(lowerName) ||
    /\b(?:fresh|frozen|cold\s*drinks?|category|section|price|stock|units?|qty|quantity|₹|rs\.?|not\s+added|add\s+it|create\s+it|all\s+the\s+details|confirm|go\s+ahead|yes|do\s+it)\b/i.test(
      pLower
    ) ||
    /^\s*₹?\+?\d+(?:\.\d+)?\s*(?:units?)?\s*$/i.test(currentPrompt) ||
    /\b(?:frozen|fresh|cold\s*drinks?|added|cozied|slide|section|catalog)\b/i.test(replyText);

  if (!currentParticipates) return null;

  return {
    type: "ADD_PRODUCT",
    name: rawName,
    price,
    stock,
    category,
  };
}

/**
 * Rewrites misleading past-tense AI copy ("I have added...") whenever an unconfirmed
 * action card is attached so the user knows to tap Confirm to save it.
 */
export function rewriteFalseSuccessActionReply(
  reply: string,
  action: Record<string, any> | null | undefined,
  options?: { recoveredByFallback?: boolean }
): string {
  const cleanReply = String(reply || "").trim();
  if (!action || !action.type) return cleanReply;

  const mentionsConfirm = /\b(?:confirm|tap\s+confirm|click\s+confirm|review\s+below|below\s+to\s+(?:save|apply|create|add|confirm))\b/i.test(
    cleanReply
  );
  const claimsAlreadyDone =
    /\b(?:i\s+have\s+(?:now\s+)?(?:manually\s+)?(?:added|created|saved|updated|increased|decreased|reduced|changed|set|recorded)|i've\s+(?:added|created|saved|updated|increased|decreased|reduced|changed|set|recorded)|has\s+been\s+(?:successfully\s+)?(?:added|created|saved|updated|increased|decreased|reduced|changed|set|recorded)|successfully\s+(?:added|created|saved|updated)|done!\s*(?:i\s+)?(?:added|created|saved|updated)|is\s+all\s+cozied\s+up|all\s+set\s+in\s+the)\b/i.test(
      cleanReply
    );

  if (action.type === "ADD_PRODUCT") {
    if (!cleanReply || claimsAlreadyDone || (options?.recoveredByFallback && !mentionsConfirm)) {
      const items =
        Array.isArray(action.products) && action.products.length > 0
          ? action.products
          : [{ name: action.name, price: action.price, stock: action.stock ?? 0, category: action.category }];
      if (items.length === 1) {
        const it = items[0];
        const rawCat = String(it.category || "fresh").trim().toLowerCase();
        const prettyCat =
          rawCat === "cold drinks"
            ? "Cold Drinks"
            : rawCat.charAt(0).toUpperCase() + rawCat.slice(1);
        return `Ready to add **${it.name}** (₹${it.price} · Stock: ${it.stock ?? 0} · ${prettyCat}). Tap **Confirm** below to save it to your catalog:`;
      }
      const listStr = items.map((it: any) => `**${it.name}** (₹${it.price}, Stock: ${it.stock ?? 0})`).join(", ");
      return `Ready to add ${items.length} products: ${listStr}. Tap **Confirm** below to save them to your catalog:`;
    }
  } else if (action.type === "ADD_EXPENSE") {
    if (!cleanReply || claimsAlreadyDone) {
      return `Ready to record **${action.title}** (₹${action.amount} · ${action.category || "expense"}). Tap **Confirm** below to save it:`;
    }
  } else if (action.type === "UPDATE_STOCK") {
    const claimsWrongDelete =
      /\b(?:remove\s+the\b[\s\S]{0,60}?\bfrom\s+the\s+catalog|permanently\s+delete\s+the\s+item|delete\s+this\s+product)\b/i.test(
        cleanReply
      );
    if (!cleanReply || claimsAlreadyDone || claimsWrongDelete) {
      const delta = Number(action.quantityChange) || 0;
      const deltaStr = delta >= 0 ? `+${delta}` : `${delta}`;
      return `Ready to update stock for **${action.productName}** (${action.currentStock ?? 0} ➔ **${action.newStock ?? 0} units**, ${deltaStr}). Tap **Confirm Stock Update** below to apply it:`;
    }
  } else if (action.type === "UPDATE_PRICE") {
    if (!cleanReply || claimsAlreadyDone) {
      return `Ready to update price for **${action.productName}** (₹${action.currentPrice ?? 0} ➔ **₹${action.newPrice ?? 0}**). Tap **Confirm Price Update** below to apply it:`;
    }
  }

  return cleanReply;
}

/**
 * Normalizes audio MIME types for Gemini REST / SDK inlineData payloads
 * (strips ";codecs=opus" suffixes that degrade transcription quality).
 */
export function normalizeAudioMimeType(rawMime?: string): string {
  const base = String(rawMime || "audio/webm").split(";")[0].trim().toLowerCase();
  if (base === "audio/x-m4a" || base === "audio/m4a") return "audio/mp4";
  if (base === "audio/wave" || base === "audio/x-wav") return "audio/wav";
  if (base.startsWith("audio/")) return base;
  return "audio/webm";
}

/**
 * Strips model commentary, quotes, and silence/noise tags from ASR output.
 */
export function sanitizeTranscriptText(raw: string): string {
  let out = String(raw || "").trim();
  out = out
    .replace(/^(?:transcript|transcription|output|text)\s*:\s*/i, "")
    .replace(/^["'`“”]+|["'`“”]+$/g, "")
    .replace(/\[(?:music|silence|inaudible|noise|background\s+noise|blank_audio|applause)\]/gi, "")
    .replace(/\((?:music|silence|inaudible|noise|background\s+noise)\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return out;
}
