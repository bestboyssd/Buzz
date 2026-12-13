import test from "node:test";
import assert from "node:assert/strict";
import { Catalog, MessageProcessor, type A2uiMessage } from "@a2ui/web_core/v0_9";
import {
  BASIC_COMPONENTS,
  V09_SPEC_FUNCTIONS,
} from "@a2ui/web_core/v0_9/basic_catalog";
import {
  BUZZ_A2UI_CATALOG_ID,
  MAX_A2UI_BILL_AMOUNT,
  MAX_A2UI_PRODUCT_STOCK,
  classifyAndValidateA2uiAction,
  compactA2uiMessagesForPersistence,
  extractA2uiFromText,
  getPrimaryA2uiSurfaceId,
  normalizeA2uiEnvelopes,
  synthesizeA2uiQuickPickFromReply,
} from "./a2uiProtocol";
import {
  extractAndStripAiActions,
  stripStreamingJsonTail,
} from "./aiActionParser";
import { buildGeminiChatPayload } from "../../cloudflare-worker/buzz-ai.mjs";

test("extractA2uiFromText and extractAndStripAiActions cleanly separate A2UI JSONL from prose without leaking JSON or colliding with legacy action", () => {
  const raw = [
    "Here is an interactive restock planner for **Paratha**.",
    "```a2ui",
    '{"version":"v0.9","createSurface":{"surfaceId":"restock_1","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}',
    '{"version":"v0.9","updateComponents":{"surfaceId":"restock_1","components":[{"id":"root","component":"Card","child":"col"},{"id":"col","component":"Column","children":["title","qty","btn"]},{"id":"title","component":"Text","text":"Restock Paratha","variant":"h3"},{"id":"qty","component":"TextField","label":"Units to add","variant":"number","value":{"path":"/form/qty"}},{"id":"btn_txt","component":"Text","text":"Apply"},{"id":"btn","component":"Button","child":"btn_txt","variant":"primary","action":{"event":{"name":"submit_restock","context":{"productName":"Paratha","quantityChange":{"path":"/form/qty"}}}}}]}}',
    '{"version":"v0.9","updateDataModel":{"surfaceId":"restock_1","value":{"form":{"qty":"50"}}}}',
    "```",
  ].join("\n");

  const extracted = extractAndStripAiActions(raw);
  assert.equal(extracted.cleanText, "Here is an interactive restock planner for **Paratha**.");
  assert.equal(extracted.action, null);
  assert.ok(Array.isArray(extracted.a2uiMessages));
  assert.equal(extracted.a2uiMessages!.length, 3);
  assert.equal(getPrimaryA2uiSurfaceId(extracted.a2uiMessages), "restock_1");
});

test("stripStreamingJsonTail suppresses incomplete ```a2ui fences mid-stream so raw JSON never flashes", () => {
  const partialStream =
    'Sure, opening the restock calculator:\n```a2ui\n{"version":"v0.9","createSurface":{"surfaceId":"s1"';
  const clean = stripStreamingJsonTail(partialStream);
  assert.equal(clean, "Sure, opening the restock calculator:");
  assert.ok(!clean.includes("createSurface"));
  assert.ok(!clean.includes("```"));
});

test("normalizeA2uiEnvelopes upgrades shorthand LLM A2UI into strict v0.9 accepted by real @a2ui/web_core MessageProcessor", () => {
  const shorthandEnvelopes = [
    {
      createSurface: {
        surfaceId: "short_1",
        root: "main_card",
      },
    },
    {
      updateComponents: {
        surfaceId: "short_1",
        components: [
          { id: "main_card", type: "Card", children: ["hdr", "qty_input", "cat_pick", "go_btn"] },
          { id: "hdr", type: "Heading", level: 2, text: "Quick Restock" },
          { id: "qty_input", type: "NumberField", label: "Quantity", bind: "/order/qty" },
          {
            id: "cat_pick",
            type: "Select",
            label: "Category",
            options: ["fresh", "frozen", "cold drinks"],
            bind: "/order/category",
          },
          { id: "go_btn", type: "Button", label: "Save Stock", primary: true, action: "submit_restock" },
        ],
      },
    },
    {
      updateDataModel: {
        surfaceId: "short_1",
        value: { order: { qty: "25", category: ["fresh"] } },
      },
    },
  ];

  const normalized = normalizeA2uiEnvelopes(shorthandEnvelopes);
  assert.equal(normalized.length, 3);

  const testCatalog = new Catalog(
    BUZZ_A2UI_CATALOG_ID,
    "0.9",
    BASIC_COMPONENTS,
    V09_SPEC_FUNCTIONS
  );
  const processor = new MessageProcessor([testCatalog], async () => {}, {
    version: "v0.9",
    reportErrorsOnly: true,
  });

  processor.processMessages(normalized as unknown as A2uiMessage[]);

  const surface = processor.model.getSurface("short_1");
  assert.ok(surface, "Surface short_1 should be created in MessageProcessor");
  const rootComp = surface.componentsModel.get("root");
  assert.ok(rootComp, "Top-level main_card should be normalized to component id 'root'");
  assert.equal(rootComp.type, "Card");
  assert.equal(surface.dataModel.get("/order/qty"), "25");
  assert.deepEqual(surface.dataModel.get("/order/category"), ["fresh"]);
});

test("compactA2uiMessagesForPersistence preserves valid envelopes and caps oversized payloads safely", () => {
  const valid = extractA2uiFromText(
    '```a2ui\n{"createSurface":{"surfaceId":"persist_1"}}\n{"updateComponents":{"surfaceId":"persist_1","components":[{"id":"root","component":"Text","text":"Hello"}]}}\n```'
  ).a2uiMessages;
  const compacted = compactA2uiMessagesForPersistence(valid);
  assert.ok(compacted && compacted.length === 2);
  assert.equal(getPrimaryA2uiSurfaceId(compacted), "persist_1");
  assert.equal(compactA2uiMessagesForPersistence([]), undefined);
});

test("classifyAndValidateA2uiAction enforces isRealAdmin, role-change block, and 10,000 stock/amount caps", () => {
  const storeContext = {
    products: [
      { id: "prod_paratha", name: "Paratha", price: 20, stock: 120, category: "fresh" },
    ],
    recentBills: [{ id: "bill_12345678", total: 150, items: [{ name: "Paratha", quantity: 3 }] }],
    otherCosts: [{ id: "exp_1", title: "Ice", amount: 50, category: "expense" }],
  };

  // 1. Non-admin attempting POS mutation -> blocked
  const nonAdminRes = classifyAndValidateA2uiAction(
    {
      name: "submit_restock",
      surfaceId: "s1",
      context: { productName: "Paratha", quantityChange: 50 },
    },
    { isRealAdmin: false, storeContext }
  );
  assert.equal(nonAdminRes.kind, "blocked");

  // 2. Admin attempting role escalation -> blocked
  const roleRes = classifyAndValidateA2uiAction(
    {
      name: "promote_user",
      surfaceId: "s1",
      context: { email: "staff@example.com", role: "admin" },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(roleRes.kind, "blocked");

  // 3. Stock exceeding MAX_A2UI_PRODUCT_STOCK (10,000) -> blocked
  const overStockRes = classifyAndValidateA2uiAction(
    {
      name: "submit_restock",
      surfaceId: "s1",
      context: { productName: "Paratha", quantityChange: MAX_A2UI_PRODUCT_STOCK + 50 },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(overStockRes.kind, "blocked");

  // 4. Expense exceeding MAX_A2UI_BILL_AMOUNT (10,000) -> blocked
  const overExpenseRes = classifyAndValidateA2uiAction(
    {
      name: "add_expense",
      surfaceId: "s1",
      context: { title: "Bulk Flour", amount: MAX_A2UI_BILL_AMOUNT + 1 },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(overExpenseRes.kind, "blocked");

  // 5. Valid admin restock -> pos_mutation routed through validateAction
  let validatorCalled = false;
  const validRes = classifyAndValidateA2uiAction(
    {
      name: "submit_restock",
      surfaceId: "s1",
      context: { productName: "Paratha", quantityChange: "50" },
    },
    {
      isRealAdmin: true,
      storeContext,
      validateAction: (cand) => {
        validatorCalled = true;
        return cand as any;
      },
    }
  );
  assert.equal(validatorCalled, true);
  assert.equal(validRes.kind, "pos_mutation");
  if (validRes.kind === "pos_mutation") {
    assert.equal(validRes.action.type, "UPDATE_STOCK");
    assert.equal(validRes.action.productId, "prod_paratha");
    assert.equal(validRes.action.newStock, 170);
  }

  // 6. Local dismiss -> local_ui
  const dismissRes = classifyAndValidateA2uiAction(
    { name: "dismiss", surfaceId: "s1" },
    { isRealAdmin: false, storeContext }
  );
  assert.equal(dismissRes.kind, "local_ui");

  // 7. Interactive comparison / follow-up -> agent_followup
  const followUpRes = classifyAndValidateA2uiAction(
    {
      name: "compare_items",
      surfaceId: "s1",
      context: { items: ["Paratha", "Kachori"], range: "7d" },
    },
    { isRealAdmin: false, storeContext }
  );
  assert.equal(followUpRes.kind, "agent_followup");
  if (followUpRes.kind === "agent_followup") {
    assert.ok(followUpRes.prompt.includes("Paratha, Kachori"));
  }
});

test("Cloudflare Worker buildGeminiChatPayload raises maxOutputTokens to 3072 and scopes A2UI prompt instructions", () => {
  const interactivePayload = buildGeminiChatPayload(
    "Open an interactive restock planner form for Paratha",
    [],
    { appVersion: "1.4.5", products: [{ id: "p1", name: "Paratha", price: 20, stock: 10 }] },
    []
  );
  assert.equal(interactivePayload.generationConfig.maxOutputTokens, 3072);
  assert.equal(interactivePayload.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
  const sysText = interactivePayload.systemInstruction.parts[0].text;
  assert.ok(sysText.includes("INTERACTIVE A2UI"));
  assert.ok(sysText.includes(BUZZ_A2UI_CATALOG_ID));

  const casualPayload = buildGeminiChatPayload(
    "hi",
    [],
    { appVersion: "1.4.5", products: [] },
    []
  );
  const casualSysText = casualPayload.systemInstruction.parts[0].text;
  assert.ok(!casualSysText.includes("INTERACTIVE A2UI"));
});

test("normalizeA2uiEnvelopes preserves Buzz Card headers, MetricRow, Button tones, and POS Lucide icon names", () => {
  const normalized = normalizeA2uiEnvelopes(
    [
      {
        version: "v0.9",
        createSurface: { surfaceId: "buzz_styled", catalogId: BUZZ_A2UI_CATALOG_ID },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "buzz_styled",
          components: [
            {
              id: "root",
              component: "Card",
              title: "Restock Planner",
              subtitle: "Inventory Ledger",
              icon: "package",
              status: "Ready",
              tone: "emerald",
              child: "col",
            },
            { id: "col", component: "Column", children: ["ic", "m1", "btn"] },
            { id: "ic", component: "Icon", name: "package" },
            {
              id: "m1",
              component: "MetricRow",
              label: "Paratha Stock",
              previousValue: "12",
              value: "62 units",
              delta: "+50",
              tone: "emerald",
              striped: true,
            },
            { id: "btn_t", component: "Text", text: "Confirm Restock" },
            {
              id: "btn",
              component: "Button",
              child: "btn_t",
              variant: "primary",
              tone: "emerald",
              fullWidth: true,
              action: { event: { name: "submit_restock" } },
            },
          ],
        },
      },
    ],
    "fallback"
  );

  const updateMsg = normalized.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  assert.ok(updateMsg);
  const comps = updateMsg.updateComponents.components;
  const card = comps.find((c) => c.id === "root");
  assert.equal(card?.title, "Restock Planner");
  assert.equal(card?.subtitle, "Inventory Ledger");
  assert.equal(card?.icon, "package");
  assert.equal(card?.status, "Ready");
  assert.equal(card?.tone, "emerald");

  const icon = comps.find((c) => c.id === "ic");
  assert.equal(icon?.name, "package");

  const metric = comps.find((c) => c.id === "m1");
  assert.equal(metric?.component, "MetricRow");
  assert.equal(metric?.previousValue, "12");
  assert.equal(metric?.value, "62 units");
  assert.equal(metric?.delta, "+50");
  assert.equal(metric?.striped, true);

  const btn = comps.find((c) => c.id === "btn");
  assert.equal(btn?.tone, "emerald");
  assert.equal(btn?.fullWidth, true);
});

test("classifyAndValidateA2uiAction unwraps ChoicePicker arrays for stock quick-picks, blocks empty choices, and formats clean follow-ups", () => {
  const storeContext = {
    products: [{ id: "p1", name: "Paratha", price: 20, stock: 12 }],
    recentBills: [],
    otherCosts: [],
  };

  // Array-bound ChoicePicker stock quick-pick ("+25 units") -> real UPDATE_STOCK
  const stockPick = classifyAndValidateA2uiAction(
    {
      name: "submit_restock",
      surfaceId: "buzz_pick",
      context: { productName: "Paratha", quantityChange: ["+25 units"] },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(stockPick.kind, "pos_mutation");
  if (stockPick.kind === "pos_mutation") {
    assert.equal(stockPick.action.type, "UPDATE_STOCK");
    assert.equal(stockPick.action.newStock, 37);
    assert.equal(stockPick.action.quantityChange, 25);
  }

  // Empty selection blocked cleanly
  const emptyPick = classifyAndValidateA2uiAction(
    { name: "select_category", surfaceId: "buzz_pick", context: { choice: [] } },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(emptyPick.kind, "blocked");

  // Natural follow-up formatting (no robotic [Interactive UI Selection] brackets)
  const categoryPick = classifyAndValidateA2uiAction(
    {
      name: "select_category",
      surfaceId: "buzz_pick",
      context: { productName: "Momo", price: 60, category: ["Frozen"] },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(categoryPick.kind, "agent_followup");
  if (categoryPick.kind === "agent_followup") {
    assert.ok(!categoryPick.prompt.includes("[Interactive UI"));
    assert.ok(categoryPick.prompt.includes("Momo"));
    assert.ok(categoryPick.prompt.includes("Frozen"));
    assert.equal(categoryPick.displayLabel, "Frozen");
  }
});

test("normalizeA2uiEnvelopes enforces strictly 1 surface per message and max 3 options preserving Custom as the 3rd option", () => {
  const normalized = normalizeA2uiEnvelopes(
    [
      {
        version: "v0.9",
        createSurface: { surfaceId: "card_one", catalogId: BUZZ_A2UI_CATALOG_ID },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "card_one",
          components: [
            { id: "root", component: "Card", child: "picker" },
            {
              id: "picker",
              component: "ChoicePicker",
              variant: "mutuallyExclusive",
              options: [
                { label: "+10 units", value: "10" },
                { label: "+25 units", value: "25" },
                { label: "+50 units", value: "50" },
                { label: "+100 units", value: "100" },
                { label: "Custom", value: "custom" },
              ],
              value: { path: "/qty" },
            },
          ],
        },
      },
      // Second surface must be dropped so strictly 1 card renders at a time
      {
        version: "v0.9",
        createSurface: { surfaceId: "card_two", catalogId: BUZZ_A2UI_CATALOG_ID },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "card_two",
          components: [{ id: "root", component: "Text", text: "Should be ignored" }],
        },
      },
    ],
    "fallback"
  );

  const surfaceIds = new Set(
    normalized.map((env) => {
      if ("createSurface" in env) return env.createSurface.surfaceId;
      if ("updateComponents" in env) return env.updateComponents.surfaceId;
      if ("updateDataModel" in env) return env.updateDataModel.surfaceId;
      return env.deleteSurface.surfaceId;
    })
  );
  assert.deepEqual(Array.from(surfaceIds), ["card_one"]);

  const updateMsg = normalized.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  assert.ok(updateMsg);
  const picker = updateMsg.updateComponents.components.find((c) => c.id === "picker");
  const opts = picker?.options as Array<{ label: string; value: string }>;
  assert.equal(opts.length, 3);
  assert.equal(opts[0].value, "10");
  assert.equal(opts[1].value, "25");
  assert.equal(opts[2].value, "custom");
});

test("classifyAndValidateA2uiAction handles Custom stock values, blocks blank Custom, and sends natural follow-up messages", () => {
  const storeContext = {
    products: [{ id: "p1", name: "Paratha", price: 20, stock: 12 }],
  };

  // Blank custom input is cleanly blocked
  const blankCustom = classifyAndValidateA2uiAction(
    {
      name: "choose_stock",
      surfaceId: "buzz_pick",
      context: { sendAsMessage: true, productName: "Paratha", quantity: ["custom"] },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(blankCustom.kind, "blocked");

  // Filled custom value ("custom:120") -> auto-sends natural message
  const filledCustom = classifyAndValidateA2uiAction(
    {
      name: "choose_stock",
      surfaceId: "buzz_pick",
      context: { sendAsMessage: true, productName: "Paratha", quantity: ["custom:120"] },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(filledCustom.kind, "agent_followup");
  if (filledCustom.kind === "agent_followup") {
    assert.equal(filledCustom.prompt, "Add 120 stock to Paratha");
    assert.equal(filledCustom.displayLabel, "+120 units");
  }

  // Category quick-pick -> auto-sends clean natural message
  const catFollowup = classifyAndValidateA2uiAction(
    {
      name: "choose_category",
      surfaceId: "buzz_pick",
      context: {
        sendAsMessage: true,
        productName: "Duck",
        price: 10,
        stock: 10,
        category: ["frozen"],
      },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(catFollowup.kind, "agent_followup");
  if (catFollowup.kind === "agent_followup") {
    assert.equal(catFollowup.prompt, "Add Duck (₹10, stock 10) in Frozen category");
  }
});

test("synthesizeA2uiQuickPickFromReply builds 3-option Category and Stock+Custom cards when worker omits A2UI, and stays silent for normal Q&A", () => {
  const storeContext = {
    products: [{ id: "p1", name: "Paratha", price: 20, stock: 12 }],
  };

  // 1. Exact scenario from user's screenshot ("Add Duck" -> 3 numbered questions)
  const catCard = synthesizeA2uiQuickPickFromReply(
    "1. What is the price of Duck?\n2. What is the initial stock quantity?\n3. Which category should it be placed in (fresh, frozen, or cold drinks)?",
    "Add Duck",
    storeContext
  );
  assert.ok(catCard && catCard.length > 0);
  const catUpdate = catCard.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const catPicker = catUpdate?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  const catOpts = catPicker?.options as Array<{ label: string; value: string }>;
  assert.equal(catOpts.length, 3);
  assert.deepEqual(
    catOpts.map((o) => o.value),
    ["fresh", "frozen", "cold drinks"]
  );

  // 2. Restock quantity question -> 2 presets + Custom as 3rd option
  const stockCard = synthesizeA2uiQuickPickFromReply(
    "How many units would you like to add to Paratha?",
    "Restock Paratha",
    storeContext
  );
  assert.ok(stockCard && stockCard.length > 0);
  const stockUpdate = stockCard.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const stockPicker = stockUpdate?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  const stockOpts = stockPicker?.options as Array<{ label: string; value: string }>;
  assert.equal(stockOpts.length, 3);
  assert.equal(stockOpts[2].value, "custom");
  assert.equal(stockOpts[2].label, "Custom");

  // 3. Normal Q&A -> undefined (no unsolicited card)
  const plainReply = synthesizeA2uiQuickPickFromReply(
    "Today's total revenue is ₹2,450 across 14 bills.",
    "How much sales today?",
    storeContext
  );
  assert.equal(plainReply, undefined);
});

test("extractAndStripAiActions strips and parses square-bracket pseudo-actions like [ADD_PRODUCT: name=\"Duck\", price=10, stock=10]", () => {
  const raw = `[ADD_PRODUCT: name="Duck", price=10, stock=10]\n\nGreat! I have successfully added **Duck** to your store with a price of ₹10 and an initial stock of 10 units.`;
  const parsed = extractAndStripAiActions(raw);
  assert.ok(!parsed.cleanText.includes("[ADD_PRODUCT"));
  assert.ok(parsed.action);
  assert.equal(parsed.action?.type, "ADD_PRODUCT");
  assert.equal(parsed.action?.name, "Duck");
  assert.equal(parsed.action?.price, 10);
  assert.equal(parsed.action?.stock, 10);

  const partial = stripStreamingJsonTail(`Sure! [ADD_PRODUCT: name="Duck", price=10`);
  assert.equal(partial, "Sure!");
});



