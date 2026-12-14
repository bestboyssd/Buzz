import test from "node:test";
import assert from "node:assert/strict";
import { Catalog, MessageProcessor, type A2uiMessage } from "@a2ui/web_core/v0_9";
import {
  BASIC_COMPONENTS,
  V09_SPEC_FUNCTIONS,
} from "@a2ui/web_core/v0_9/basic_catalog";
import { buzzA2uiCatalog } from "../components/ai/a2uiCatalog";
import {
  BUZZ_A2UI_CATALOG_ID,
  MAX_A2UI_BILL_AMOUNT,
  MAX_A2UI_PRODUCT_STOCK,
  classifyAndValidateA2uiAction,
  compactA2uiMessagesForPersistence,
  extractA2uiFromText,
  getPrimaryA2uiSurfaceId,
  interceptAssumedProductAction,
  normalizeA2uiEnvelopes,
  synthesizeA2uiQuickPickFromReply,
} from "./a2uiProtocol";
import {
  extractAndStripAiActions,
  inferAddProductFromConversation,
  rewriteFalseSuccessActionReply,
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

test("Cloudflare Worker buildGeminiChatPayload includes zero-assumption and autonomous compact A2UI card rules even on open-ended prompts", () => {
  const suggestionPayload = buildGeminiChatPayload(
    "Which product should I add to my store?",
    [],
    { appVersion: "1.4.6", products: [{ id: "p1", name: "Paratha", price: 20, stock: 10 }] },
    []
  );
  assert.equal(suggestionPayload.generationConfig.maxOutputTokens, 3072);
  assert.equal(suggestionPayload.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
  const sysText = suggestionPayload.systemInstruction.parts[0].text;
  assert.ok(sysText.includes("ZERO ASSUMPTIONS"));
  assert.ok(sysText.includes("sendTemplate"));
  assert.ok(sysText.includes("customMode"));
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

test("compact AI-authored ```a2ui``` card shorthand compiles into spec-valid v0.9 envelopes accepted by MessageProcessor with max 3 options and hints", () => {
  const rawReply = [
    "Here are a few top snack ideas that fit your menu well:",
    "```a2ui",
    JSON.stringify({
      kicker: "SUGGESTIONS",
      title: "Pick a product to add",
      subtitle: "Select one to start adding, or type your own",
      options: [
        { label: "Chicken Momo", value: "Chicken Momo", hint: "High demand" },
        { label: "Paneer Roll", value: "Paneer Roll", hint: "Great margin" },
        { label: "Veg Cutlet", value: "Veg Cutlet", hint: "Fast prep" },
        { label: "Custom", value: "custom", hint: "Type your own" },
      ],
      customMode: "text",
      customPlaceholder: "Type a product name...",
      confirmLabel: "Confirm",
      sendTemplate: "Add {choice} as a new product",
    }),
    "```",
  ].join("\n");

  const extracted = extractAndStripAiActions(rawReply);
  assert.equal(extracted.cleanText, "Here are a few top snack ideas that fit your menu well:");
  assert.equal(extracted.action, null);
  assert.ok(extracted.a2uiMessages && extracted.a2uiMessages.length === 3);

  const updateMsg = extracted.a2uiMessages.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  assert.ok(updateMsg);
  const picker = updateMsg.updateComponents.components.find((c) => c.component === "ChoicePicker");
  assert.ok(picker);
  assert.equal(picker.customMode, "text");
  const opts = picker.options as Array<{ label: string; value: string; hint?: string }>;
  assert.equal(opts.length, 3);
  assert.equal(opts[0].label, "Chicken Momo");
  assert.equal(opts[0].hint, "High demand");
  assert.equal(opts[1].label, "Paneer Roll");
  assert.equal(opts[2].value, "custom");

  const processor = new MessageProcessor([buzzA2uiCatalog], async () => {}, {
    version: "v0.9",
  });
  processor.processMessages(extracted.a2uiMessages as unknown as A2uiMessage[]);
  const surfaceId = getPrimaryA2uiSurfaceId(extracted.a2uiMessages)!;
  const surface = processor.model.getSurface(surfaceId);
  assert.ok(surface, "Compiled compact card surface should mount in MessageProcessor");
  assert.deepEqual(surface.dataModel.get("/choice"), ["Chicken Momo"]);
});

test("classifyAndValidateA2uiAction supports sendTemplate for freeform text, currency, units, and choose_price", () => {
  const storeContext = { products: [] };

  const customProductRes = classifyAndValidateA2uiAction(
    {
      name: "pick_option",
      surfaceId: "buzz_suggest",
      context: {
        sendAsMessage: true,
        customMode: "text",
        sendTemplate: "Add {choice} as a new product",
        choice: ["custom:Cheese Corn Momo"],
      },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(customProductRes.kind, "agent_followup");
  if (customProductRes.kind === "agent_followup") {
    assert.equal(customProductRes.prompt, "Add Cheese Corn Momo as a new product");
    assert.equal(customProductRes.displayLabel, "Cheese Corn Momo");
  }

  const customPriceRes = classifyAndValidateA2uiAction(
    {
      name: "choose_price",
      surfaceId: "buzz_price",
      context: {
        sendAsMessage: true,
        customMode: "currency",
        sendTemplate: "Add Duck at ₹{choice}",
        choice: ["custom:35"],
      },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(customPriceRes.kind, "agent_followup");
  if (customPriceRes.kind === "agent_followup") {
    assert.equal(customPriceRes.prompt, "Add Duck at ₹35");
    assert.equal(customPriceRes.displayLabel, "₹35");
  }

  const invalidPrice = classifyAndValidateA2uiAction(
    {
      name: "choose_price",
      surfaceId: "buzz_price",
      context: {
        sendAsMessage: true,
        customMode: "currency",
        sendTemplate: "Add Duck at ₹{choice}",
        choice: ["custom:-5"],
      },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(invalidPrice.kind, "blocked");
});

test("interceptAssumedProductAction blocks guessed price/stock/category and passes through when all fields are user-provided", () => {
  const missingPrice = interceptAssumedProductAction(
    { type: "ADD_PRODUCT", name: "Duck", price: 50, stock: 10, category: "fresh" },
    ["Add Duck"]
  );
  assert.ok(missingPrice);
  assert.equal(missingPrice.missingField, "price");

  const missingStock = interceptAssumedProductAction(
    { type: "ADD_PRODUCT", name: "Duck", price: 40, stock: 10, category: "fresh" },
    ["Add Duck ₹40"]
  );
  assert.ok(missingStock);
  assert.equal(missingStock.missingField, "stock");

  const missingCat = interceptAssumedProductAction(
    { type: "ADD_PRODUCT", name: "Duck", price: 10, stock: 10, category: "fresh" },
    ["Add Duck", "10, 10"]
  );
  assert.ok(missingCat);
  assert.equal(missingCat.missingField, "category");

  const complete = interceptAssumedProductAction(
    { type: "ADD_PRODUCT", name: "Duck", price: 10, stock: 10, category: "frozen" },
    ["Add Duck", "10, 10", "Add Duck (₹10, stock 10) in Frozen category"]
  );
  assert.equal(complete, null);

  const fromPhoto = interceptAssumedProductAction(
    { type: "ADD_PRODUCT", name: "Coke", price: 40, stock: 20, category: "cold drinks" },
    ["Add this from the image"],
    { hasAttachments: true }
  );
  assert.equal(fromPhoto, null);
});

test("synthesizeA2uiQuickPickFromReply turns price questions and numbered recommendation lists into sleek 3-option cards", () => {
  const storeContext = { products: [{ id: "p1", name: "Paratha", price: 20, stock: 12 }] };

  const priceCard = synthesizeA2uiQuickPickFromReply(
    "What selling price should **Duck** have?",
    "Add Duck",
    storeContext
  );
  assert.ok(priceCard && priceCard.length === 3);
  const priceUpdate = priceCard.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const pricePicker = priceUpdate?.updateComponents.components.find(
    (c) => c.component === "ChoicePicker"
  );
  assert.equal(pricePicker?.customMode, "currency");

  const suggestCard = synthesizeA2uiQuickPickFromReply(
    [
      "Here are 4 great products you could add to your store:",
      "1. **Chicken Momo** — Popular evening snack",
      "2. **Paneer Roll** — High margin",
      "3. **Veg Cutlet** — Quick seller",
      "4. **Mango Lassi** — Great summer drink",
      "Which one would you like to add?",
    ].join("\n"),
    "Which product should I add?",
    storeContext
  );
  assert.ok(suggestCard && suggestCard.length === 3);
  const suggestUpdate = suggestCard.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const suggestPicker = suggestUpdate?.updateComponents.components.find(
    (c) => c.component === "ChoicePicker"
  );
  assert.equal(suggestPicker?.customMode, "text");
  const suggestOpts = suggestPicker?.options as Array<{ label: string; value: string; hint?: string }>;
  assert.equal(suggestOpts.length, 3);
  assert.equal(suggestOpts[0].label, "Chicken Momo");
  assert.equal(suggestOpts[0].hint, "Popular evening snack");
  assert.equal(suggestOpts[1].label, "Paneer Roll");
  assert.equal(suggestOpts[2].value, "custom");
});

test("product category pickers ALWAYS enforce exact order Fresh -> Frozen -> Cold Drinks with NO Custom option, while product suggestions keep Custom", () => {
  // 1. Compact AI-authored card with wrong order + Custom (exact bug reported by user: Frozen, Fresh, Custom)
  const malformedCompact = [
    "Which category should **Duck** go in?",
    "```a2ui",
    JSON.stringify({
      kicker: "CATEGORY",
      title: "Choose category",
      subtitle: "Pick the section for Duck",
      options: [
        { label: "Frozen", value: "Frozen", hint: "Freezer items" },
        { label: "Fresh", value: "Fresh" },
        { label: "Custom", value: "custom" },
      ],
      customMode: "text",
      customPlaceholder: "Type a category...",
      confirmLabel: "Confirm",
      sendTemplate: "Put Duck in {choice} category",
    }),
    "```",
  ].join("\n");

  const extracted = extractAndStripAiActions(malformedCompact);
  assert.ok(extracted.a2uiMessages && extracted.a2uiMessages.length === 3);
  const updateMsg = extracted.a2uiMessages.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const picker = updateMsg?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  assert.ok(picker);
  assert.equal(picker.customMode, undefined);
  assert.equal(picker.customPlaceholder, undefined);
  const opts = picker.options as Array<{ label: string; value: string; hint?: string }>;
  assert.deepEqual(
    opts.map((o) => ({ label: o.label, value: o.value })),
    [
      { label: "Fresh", value: "fresh" },
      { label: "Frozen", value: "frozen" },
      { label: "Cold Drinks", value: "cold drinks" },
    ]
  );
  // Preserves valid AI hint on Frozen even after reordering
  assert.equal(opts[1].hint, "Freezer items");
  // Default selection is Fresh (1st option)
  const dataMsg = extracted.a2uiMessages.find((m) => "updateDataModel" in m) as
    | { updateDataModel: { value: { choice: string[] } } }
    | undefined;
  assert.deepEqual(dataMsg?.updateDataModel.value.choice, ["fresh"]);

  // Confirming Cold Drinks via sendTemplate produces clean capitalized message
  const confirmRes = classifyAndValidateA2uiAction(
    {
      name: "pick_option",
      surfaceId: "buzz_cat",
      context: {
        sendAsMessage: true,
        sendTemplate: "Put Duck in {choice} category",
        choice: ["cold drinks"],
      },
    },
    { isRealAdmin: true, storeContext: { products: [] } }
  );
  assert.equal(confirmRes.kind, "agent_followup");
  if (confirmRes.kind === "agent_followup") {
    assert.equal(confirmRes.prompt, "Put Duck in Cold Drinks category");
    assert.equal(confirmRes.displayLabel, "Cold Drinks");
  }

  // 2. Raw v0.9 A2UI ChoicePicker with wrong order + Custom + invalid default ["custom"] -> canonicalized cleanly
  const rawNormalized = normalizeA2uiEnvelopes([
    { createSurface: { surfaceId: "raw_cat" } },
    {
      updateComponents: {
        surfaceId: "raw_cat",
        components: [
          { id: "root", component: "Card", child: "cat_picker" },
          {
            id: "cat_picker",
            component: "ChoicePicker",
            variant: "mutuallyExclusive",
            customMode: "text",
            options: [
              { label: "Cold Drinks", value: "cold drinks" },
              { label: "Frozen", value: "frozen" },
              { label: "Custom", value: "custom" },
            ],
            value: { path: "/choice" },
          },
        ],
      },
    },
    {
      updateDataModel: {
        surfaceId: "raw_cat",
        value: { choice: ["custom"] },
      },
    },
  ]);

  const processor = new MessageProcessor([buzzA2uiCatalog], async () => {}, {
    version: "v0.9",
  });
  processor.processMessages(rawNormalized as unknown as A2uiMessage[]);
  const rawSurface = processor.model.getSurface("raw_cat");
  assert.ok(rawSurface);
  assert.deepEqual(rawSurface.dataModel.get("/choice"), ["fresh"]);
  const rawUpdate = rawNormalized.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const rawPicker = rawUpdate?.updateComponents.components.find((c) => c.id === "cat_picker");
  assert.equal(rawPicker?.customMode, undefined);
  assert.deepEqual(
    (rawPicker?.options as Array<{ label: string; value: string }>).map((o) => o.value),
    ["fresh", "frozen", "cold drinks"]
  );

  // 3. Bulleted category list without the word "category" still produces Fresh/Frozen/Cold Drinks with NO Custom
  const bulletedCat = synthesizeA2uiQuickPickFromReply(
    "Pick one for **Duck**:\n1. Frozen\n2. Fresh\n3. Cold Drinks",
    "Add Duck"
  );
  assert.ok(bulletedCat && bulletedCat.length === 3);
  const bulletedUpdate = bulletedCat.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const bulletedPicker = bulletedUpdate?.updateComponents.components.find(
    (c) => c.component === "ChoicePicker"
  );
  assert.deepEqual(
    (bulletedPicker?.options as Array<{ label: string; value: string }>).map((o) => o.label),
    ["Fresh", "Frozen", "Cold Drinks"]
  );

  // 4. Product suggestions whose names happen to start with "Fresh" or "Frozen" are NOT misclassified
  const productSuggestions = extractAndStripAiActions(
    "```a2ui\n" +
      JSON.stringify({
        kicker: "SUGGESTIONS",
        title: "Pick a drink or snack",
        options: [
          { label: "Fresh Lime Soda", value: "Fresh Lime Soda" },
          { label: "Frozen Chicken Momo", value: "Frozen Chicken Momo" },
          { label: "Custom", value: "custom" },
        ],
        customMode: "text",
        sendTemplate: "Add {choice}",
      }) +
      "\n```"
  );
  const prodUpdate = productSuggestions.a2uiMessages?.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const prodPicker = prodUpdate?.updateComponents.components.find(
    (c) => c.component === "ChoicePicker"
  );
  assert.equal(prodPicker?.customMode, "text");
  assert.deepEqual(
    (prodPicker?.options as Array<{ label: string; value: string }>).map((o) => o.value),
    ["Fresh Lime Soda", "Frozen Chicken Momo", "custom"]
  );

  // 5. Cloudflare Worker prompt explicitly enforces exact Fresh -> Frozen -> Cold Drinks with no Custom
  const workerPayload = buildGeminiChatPayload(
    "Add Duck",
    [],
    { appVersion: "1.4.6", products: [] },
    []
  );
  const workerSys = workerPayload.systemInstruction.parts[0].text;
  assert.ok(workerSys.includes("PRODUCT CATEGORY RULE"));
  assert.ok(workerSys.includes("Fresh, Frozen, Cold Drinks"));
});

test("multi-turn ADD_PRODUCT flow (cat -> ₹99 -> 67 units -> frozen) retains full history & action schema in Worker and deterministically recovers ADD_PRODUCT card on client", () => {
  const historyBeforeCategory = [
    { role: "user", content: "Add a new product called cat." },
    { role: "assistant", content: 'Got it! Let\'s set up "cat". What should be the selling price per unit?' },
    { role: "user", content: "Set price of cat to ₹99" },
    { role: "assistant", content: "Got it! What should be the initial stock quantity for cat?" },
    { role: "user", content: "Set stock of cat to 67 units" },
    { role: "assistant", content: "Got it! Which category does cat belong to?" },
  ];

  // 1. Worker payload on Turn 4 ("Put cat in frozen category") MUST include Turn 1 in contents AND ADD_PRODUCT schema in systemInstruction
  const turn4Payload = buildGeminiChatPayload(
    "Put cat in frozen category",
    historyBeforeCategory,
    { appVersion: "1.4.6", products: [{ id: "p1", name: "Paratha", price: 20, stock: 12 }] },
    []
  );
  const turn4Sys = turn4Payload.systemInstruction.parts[0].text;
  assert.ok(turn4Sys.includes('"type":"ADD_PRODUCT"'), "Worker must keep ADD_PRODUCT action schema on category follow-up turn");
  assert.ok(turn4Sys.includes("MULTI-TURN COMPLETION"));
  const serializedContents = JSON.stringify(turn4Payload.contents);
  assert.ok(
    serializedContents.includes("Add a new product called cat."),
    "Worker must not truncate Turn 1 before the 4-turn wizard completes"
  );

  // 2. Client deterministic fallback recovers exact ADD_PRODUCT on Turn 4 even if LLM only chats playfully
  const playfulReply =
    "Yay, the kitty is all cozied up in the frozen section! 🐾 How can I help you make things purr-fectly smooth with SmartRooti today?";
  const recoveredTurn4 = inferAddProductFromConversation(
    "Put cat in frozen category",
    playfulReply,
    historyBeforeCategory,
    ["Paratha"]
  );
  assert.deepEqual(recoveredTurn4, {
    type: "ADD_PRODUCT",
    name: "cat",
    price: 99,
    stock: 67,
    category: "frozen",
  });

  const cleanBubble = rewriteFalseSuccessActionReply(playfulReply, recoveredTurn4, {
    recoveredByFallback: true,
  });
  assert.equal(
    cleanBubble,
    "Ready to add **cat** (₹99 · Stock: 67 · Frozen). Tap **Confirm** below to save it to your catalog:"
  );

  // 3. Also recovers on Turn 5 ("Not added. I said all the details you need.")
  const historyAfterPlayful = [
    ...historyBeforeCategory,
    { role: "user", content: "Put cat in frozen category" },
    { role: "assistant", content: playfulReply },
  ];
  const recoveredTurn5 = inferAddProductFromConversation(
    "Not added. I said all the details you need.",
    "Oh my goodness, my whiskers got all tangled!",
    historyAfterPlayful,
    ["Paratha"]
  );
  assert.deepEqual(recoveredTurn5, {
    type: "ADD_PRODUCT",
    name: "cat",
    price: 99,
    stock: 67,
    category: "frozen",
  });

  // 4. Guards: does NOT fire if product already exists, if category is still missing, or if user asks unrelated sales Q
  assert.equal(
    inferAddProductFromConversation(
      "Put cat in frozen category",
      playfulReply,
      historyBeforeCategory,
      ["cat"]
    ),
    null
  );
  assert.equal(
    inferAddProductFromConversation(
      "Set stock of cat to 67 units",
      "Which category does cat belong to?",
      historyBeforeCategory.slice(0, 4),
      ["Paratha"]
    ),
    null
  );
  assert.equal(
    inferAddProductFromConversation(
      "How much sales today?",
      "Today's sales are ₹1,200.",
      historyAfterPlayful,
      ["Paratha"]
    ),
    null
  );
});

test("synthesizeA2uiQuickPickFromReply catches 'What should be the initial stock quantity for Cat?', 'Which category does cat belong to?', and price questions reliably", () => {
  const storeContext = { products: [{ id: "p1", name: "Paratha", price: 20, stock: 12 }] };

  // 1. Exact screenshot scenario: "Set price to 10 for Cat" -> "What should be the initial stock quantity for Cat?"
  const stockCard = synthesizeA2uiQuickPickFromReply(
    "What should be the initial stock quantity for Cat?",
    "Set price to 10 for Cat",
    storeContext,
    "buzz_cat_stock",
    ["add a new product cat", "Set price to 10 for Cat"]
  );
  assert.ok(stockCard && stockCard.length === 3, "Stock card MUST synthesize for 'What should be the initial stock quantity for Cat?'");
  const stockUpdate = stockCard.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const stockRoot = stockUpdate?.updateComponents.components.find((c) => c.id === "root");
  assert.equal(stockRoot?.kicker, "INITIAL STOCK");
  assert.equal(stockRoot?.subtitle, "Starting stock for Cat?");
  const stockPicker = stockUpdate?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  assert.equal(stockPicker?.customMode, "units");
  assert.deepEqual(
    (stockPicker?.options as Array<{ value: string }>).map((o) => o.value),
    ["25", "50", "custom"]
  );
  const stockConfirmBtn = stockUpdate?.updateComponents.components.find((c) => c.id === "confirm") as
    | { action?: { event?: { context?: Record<string, unknown> } } }
    | undefined;
  assert.equal(stockConfirmBtn?.action?.event?.context?.productName, "Cat");
  assert.equal(stockConfirmBtn?.action?.event?.context?.price, 10);

  // 2. Exact previous screenshot phrasing: "Got it! Which category does cat belong to?" after "Set stock of cat to 67 units"
  const catCard = synthesizeA2uiQuickPickFromReply(
    "Got it! Which category does cat belong to?",
    "Set stock of cat to 67 units",
    storeContext,
    "buzz_cat_cat",
    ["Add a new product called cat.", "Set price of cat to ₹99", "Set stock of cat to 67 units"]
  );
  assert.ok(catCard && catCard.length === 3, "Category card MUST synthesize for 'Which category does cat belong to?'");
  const catUpdate = catCard.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const catPicker = catUpdate?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  assert.deepEqual(
    (catPicker?.options as Array<{ label: string; value: string }>).map((o) => ({
      label: o.label,
      value: o.value,
    })),
    [
      { label: "Fresh", value: "fresh" },
      { label: "Frozen", value: "frozen" },
      { label: "Cold Drinks", value: "cold drinks" },
    ]
  );

  // 3. Quoted product name price question: 'To add "Cat" as a new product, what should be the selling price (in ₹)?'
  const priceCard = synthesizeA2uiQuickPickFromReply(
    'To add "Cat" as a new product, what should be the selling price (in ₹)?',
    "add a new product cat",
    storeContext
  );
  assert.ok(priceCard && priceCard.length === 3);
  const priceUpdate = priceCard.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const priceRoot = priceUpdate?.updateComponents.components.find((c) => c.id === "root");
  assert.equal(priceRoot?.subtitle, "What price should Cat be sold at?");

  // 4. Imperative stock prompt without question mark
  const imperativeStock = synthesizeA2uiQuickPickFromReply(
    "Please enter the initial stock quantity for Cat.",
    "Set price to 10 for Cat",
    storeContext
  );
  assert.ok(imperativeStock && imperativeStock.length === 3);

  // 5. Pure informational reply mentioning stock does NOT falsely spawn a card
  const infoReply = synthesizeA2uiQuickPickFromReply(
    "Current stock is 12 units for Paratha. Anything else I can help with?",
    "How much Paratha is left?",
    storeContext
  );
  assert.equal(infoReply, undefined);
});






