import test from "node:test";
import assert from "node:assert/strict";
import { Catalog, MessageProcessor, type A2uiMessage } from "@a2ui/web_core/v0_9";
import {
  BASIC_COMPONENTS,
  V09_SPEC_FUNCTIONS,
} from "@a2ui/web_core/v0_9/basic_catalog";
import { isFastGeneralQuestion } from "./adminAccountUtils";
import { buzzA2uiCatalog } from "../components/ai/a2uiCatalog";
import {
  BUZZ_A2UI_CATALOG_ID,
  MAX_A2UI_BILL_AMOUNT,
  MAX_A2UI_CHOICE_OPTIONS,
  MAX_A2UI_COMPONENTS_PER_SURFACE,
  MAX_A2UI_NESTING_DEPTH,
  MAX_A2UI_PRODUCT_STOCK,
  MAX_A2UI_SURFACES_PER_MESSAGE,
  buildA2uiFallbackLeadIn,
  buildA2uiReadableSummary,
  classifyAndValidateA2uiAction,
  compactA2uiMessagesForPersistence,
  continueIncompleteProductAddFromConversation,
  extractA2uiFromText,
  extractPendingProductAddDraft,
  getA2uiCardSummaryTitle,
  getPrimaryA2uiSurfaceId,
  interceptAssumedProductAction,
  isAnalyticalOrInformationalA2ui,
  normalizeA2uiEnvelopes,
  synthesizeA2uiQuickPickFromReply,
} from "./a2uiProtocol";
import {
  extractAndStripAiActions,
  inferAddProductFromConversation,
  rewriteFalseSuccessActionReply,
  stripStreamingJsonTail,
} from "./aiActionParser";
import { inferClientActionFromTurn } from "./geminiApi";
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

test("classifyAndValidateA2uiAction enforces isRealAdmin, role-change RBAC, and 10,000 stock/amount caps", () => {
  const storeContext = {
    products: [
      { id: "prod_paratha", name: "Paratha", price: 20, stock: 120, category: "fresh" },
    ],
    recentBills: [{ id: "bill_12345678", total: 150, items: [{ name: "Paratha", quantity: 3 }] }],
    otherCosts: [{ id: "exp_1", title: "Ice", amount: 50, category: "expense" }],
    accounts: [
      {
        uid: "uid_owner",
        displayName: "Suman Das",
        email: "suman.das.199972@gmail.com",
        isAdmin: true,
        isSuperAdmin: true,
        role: "admin",
      },
      {
        uid: "uid_staff",
        displayName: "Bishal Mondal",
        email: "staff@example.com",
        isAdmin: false,
        isSuperAdmin: false,
        role: "user",
      },
    ],
    currentUser: {
      uid: "uid_owner",
      displayName: "Suman Das",
      email: "suman.das.199972@gmail.com",
      isAdmin: true,
      isSuperAdmin: true,
    },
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

  // 2a. Non-admin attempting role escalation -> strictly blocked
  const staffRoleRes = classifyAndValidateA2uiAction(
    {
      name: "promote_user",
      surfaceId: "s1",
      context: { email: "staff@example.com", role: "admin" },
    },
    { isRealAdmin: false, storeContext }
  );
  assert.equal(staffRoleRes.kind, "blocked");

  // 2b. Admin attempting to demote primary owner / self -> strictly blocked
  const ownerDemoteRes = classifyAndValidateA2uiAction(
    {
      name: "demote_user",
      surfaceId: "s1",
      context: { email: "suman.das.199972@gmail.com", role: "user" },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(ownerDemoteRes.kind, "blocked");

  // 2c. Permanent Admin promoting a valid non-owner user -> UPDATE_ROLE pos_mutation
  const adminRoleRes = classifyAndValidateA2uiAction(
    {
      name: "promote_user",
      surfaceId: "s1",
      context: { email: "staff@example.com", role: "admin" },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(adminRoleRes.kind, "pos_mutation");
  if (adminRoleRes.kind === "pos_mutation") {
    assert.equal(adminRoleRes.action.type, "UPDATE_ROLE");
    assert.equal(adminRoleRes.action.userId, "uid_staff");
    assert.equal(adminRoleRes.action.isAdminRole, true);
  }

  // 2d. Permanent Admin using A2UI role picker (sendAsMessage: true) -> agent_followup
  const rolePickerRes = classifyAndValidateA2uiAction(
    {
      name: "select_user_for_role",
      surfaceId: "s1",
      context: {
        sendAsMessage: true,
        sendTemplate: "Change role of {choice}",
        choice: ["Bishal Mondal"],
      },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(rolePickerRes.kind, "agent_followup");
  if (rolePickerRes.kind === "agent_followup") {
    assert.equal(rolePickerRes.prompt, "Change role of Bishal Mondal");
  }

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

  // 5a. Valid admin restock form -> routes via Buzz AI follow-up before any POS confirmation
  const validStockFollowup = classifyAndValidateA2uiAction(
    {
      name: "submit_restock",
      surfaceId: "s1",
      context: { productName: "Paratha", quantityChange: "50" },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(validStockFollowup.kind, "agent_followup");
  if (validStockFollowup.kind === "agent_followup") {
    assert.equal(validStockFollowup.prompt, "Add 50 stock to Paratha");
  }

  // 5b. Valid admin POS mutation (update_price) -> pos_mutation routed through validateAction
  let validatorCalled = false;
  const validPriceRes = classifyAndValidateA2uiAction(
    {
      name: "update_price",
      surfaceId: "s1",
      context: { productName: "Paratha", newPrice: "25" },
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
  assert.equal(validPriceRes.kind, "pos_mutation");
  if (validPriceRes.kind === "pos_mutation") {
    assert.equal(validPriceRes.action.type, "UPDATE_PRICE");
    assert.equal(validPriceRes.action.productId, "prod_paratha");
    assert.equal(validPriceRes.action.newPrice, 25);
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

test("Cloudflare Worker buildGeminiChatPayload includes autonomous A2UI v0.9 designer prompt, full catalog, and zero-assumption rules", () => {
  const suggestionPayload = buildGeminiChatPayload(
    "Which product should I add to my store?",
    [],
    {
      appVersion: "1.4.7",
      products: [{ id: "p1", name: "Paratha", price: 20, stock: 10 }],
      currentUser: {
        uid: "owner_1",
        displayName: "Suman",
        email: "suman.das.199972@gmail.com",
        isAdmin: true,
        isSuperAdmin: true,
        role: "Owner & Super Admin",
      },
    },
    []
  );
  assert.equal(suggestionPayload.generationConfig.maxOutputTokens, 4096);
  assert.equal(suggestionPayload.generationConfig.thinkingConfig.thinkingLevel, "MINIMAL");
  const sysText = suggestionPayload.systemInstruction.parts[0].text;
  assert.ok(sysText.includes("ZERO ASSUMPTIONS"));
  assert.ok(sysText.includes("ACT LIKE AN INTERFACE DESIGNER"));
  assert.ok(sysText.includes("KpiCard"));
  assert.ok(sysText.includes("Chart (Recharts)"));
  assert.ok(sysText.includes("Table"));
  assert.ok(sysText.includes("Accordion"));
  assert.ok(sysText.includes("ProgressBar"));
  assert.ok(sysText.includes("Modal"));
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

  // Array-bound ChoicePicker stock quick-pick ("+25 units") -> routes cleanly through Buzz AI for separate native confirmation
  const stockPick = classifyAndValidateA2uiAction(
    {
      name: "submit_restock",
      surfaceId: "buzz_pick",
      context: { productName: "Paratha", quantityChange: ["+25 units"] },
    },
    { isRealAdmin: true, storeContext }
  );
  assert.equal(stockPick.kind, "agent_followup");
  if (stockPick.kind === "agent_followup") {
    assert.equal(stockPick.prompt, "Add 25 stock to Paratha");
    assert.equal(stockPick.displayLabel, "+25 units");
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

test("normalizeA2uiEnvelopes supports multi-surface (up to 3) and large searchable ChoicePicker lists (>3 options, capped at 40)", () => {
  const manyOptions = Array.from({ length: 10 }, (_, idx) => ({
    label: `Product ${idx + 1}`,
    value: `prod_${idx + 1}`,
  }));
  manyOptions.push({ label: "Custom", value: "custom" });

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
              options: manyOptions,
              value: { path: "/qty" },
            },
          ],
        },
      },
      {
        version: "v0.9",
        createSurface: { surfaceId: "card_two", catalogId: BUZZ_A2UI_CATALOG_ID },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "card_two",
          components: [{ id: "root", component: "Text", text: "Second surface" }],
        },
      },
      {
        version: "v0.9",
        createSurface: { surfaceId: "card_three", catalogId: BUZZ_A2UI_CATALOG_ID },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "card_three",
          components: [{ id: "root", component: "Text", text: "Third surface" }],
        },
      },
      // Fourth surface exceeds MAX_A2UI_SURFACES_PER_MESSAGE (3) and must be dropped
      {
        version: "v0.9",
        createSurface: { surfaceId: "card_four", catalogId: BUZZ_A2UI_CATALOG_ID },
      },
      {
        version: "v0.9",
        updateComponents: {
          surfaceId: "card_four",
          components: [{ id: "root", component: "Text", text: "Overflow surface" }],
        },
      },
    ],
    "fallback"
  );

  const surfaceIds = Array.from(
    new Set(
      normalized.map((env) => {
        if ("createSurface" in env) return env.createSurface.surfaceId;
        if ("updateComponents" in env) return env.updateComponents.surfaceId;
        if ("updateDataModel" in env) return env.updateDataModel.surfaceId;
        return env.deleteSurface.surfaceId;
      })
    )
  );
  assert.equal(MAX_A2UI_SURFACES_PER_MESSAGE, 3);
  assert.deepEqual(surfaceIds, ["card_one", "card_two", "card_three"]);

  const updateMsg = normalized.find(
    (m) => "updateComponents" in m && m.updateComponents.surfaceId === "card_one"
  ) as { updateComponents: { components: Array<Record<string, unknown>> } } | undefined;
  assert.ok(updateMsg);
  const picker = updateMsg.updateComponents.components.find((c) => c.id === "picker");
  const opts = picker?.options as Array<{ label: string; value: string }>;
  assert.equal(opts.length, 11);
  assert.equal(picker?.filterable, true, "Lists with >6 options auto-enable search filtering");
  assert.equal(opts[10].value, "custom");

  // Options exceeding MAX_A2UI_CHOICE_OPTIONS (40) are capped while preserving Custom
  const hugeOptions = [
    ...Array.from({ length: 45 }, (_, idx) => ({ label: `Item ${idx}`, value: `i_${idx}` })),
    { label: "Custom", value: "custom" },
  ];
  const cappedNorm = normalizeA2uiEnvelopes([
    {
      updateComponents: {
        surfaceId: "huge_pick",
        components: [
          { id: "root", component: "ChoicePicker", options: hugeOptions, value: [] },
        ],
      },
    },
  ]);
  const hugeUpd = cappedNorm.find((m) => "updateComponents" in m) as any;
  const hugeOpts = hugeUpd.updateComponents.components[0].options;
  assert.equal(hugeOpts.length, MAX_A2UI_CHOICE_OPTIONS);
  assert.equal(hugeOpts[MAX_A2UI_CHOICE_OPTIONS - 1].value, "custom");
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
  // Strips uneven/redundant hints on fixed Product Category options so all 3 rows look uniform
  assert.equal(opts[0].hint, undefined);
  assert.equal(opts[1].hint, undefined);
  assert.equal(opts[2].hint, undefined);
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
    {
      appVersion: "1.4.7",
      products: [],
      currentUser: {
        uid: "owner_1",
        displayName: "Suman",
        email: "suman.das.199972@gmail.com",
        isAdmin: true,
        role: "Admin",
      },
    },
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
    {
      appVersion: "1.4.7",
      products: [{ id: "p1", name: "Paratha", price: 20, stock: 12 }],
      currentUser: {
        uid: "owner_1",
        displayName: "Suman",
        email: "suman.das.199972@gmail.com",
        isAdmin: true,
        role: "Admin",
      },
    },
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

test("reproduces user screenshots: strips lopsided 'Fresh items'/'Frozen items' category hints AND continues product-add wizard when AI jokes/stalls after 'Cat category is Cold Drinks'", () => {
  // Screenshot 1: Old worker emits Fresh (Fresh items), Frozen (Frozen items), Custom -> client outputs clean uniform 3 options with ZERO hints
  const screenshot1Card = extractAndStripAiActions(
    [
      'To add "cat", I need to know the selling price, initial stock quantity, and category.',
      "```a2ui",
      JSON.stringify({
        kicker: "PRODUCT CATEGORY",
        title: "Select Category for Cat",
        subtitle: "Choose the store category",
        options: [
          { label: "Fresh", value: "fresh", hint: "Fresh items" },
          { label: "Frozen", value: "frozen", hint: "Frozen items" },
          { label: "Custom", value: "custom" },
        ],
        confirmLabel: "Confirm",
        sendTemplate: "Cat category is {choice}",
      }),
      "```",
    ].join("\n")
  );
  const s1Update = screenshot1Card.a2uiMessages?.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const s1Picker = s1Update?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  assert.deepEqual(s1Picker?.options, [
    { label: "Fresh", value: "fresh" },
    { label: "Frozen", value: "frozen" },
    { label: "Cold Drinks", value: "cold drinks" },
  ]);

  // Screenshot 2: User says "Add cat", picks Cold Drinks ("Cat category is Cold Drinks"), AI jokes "Meow-velous! ... How else can I help you?" and stops
  const historyTurn1 = [
    { role: "user", content: "Add cat" },
    {
      role: "assistant",
      content:
        'To add "cat", I need to know the selling price, initial stock quantity, and category.\n\nPlease pick a category for cat:',
    },
  ];
  const jokeReply =
    'Meow-velous! "Cat" is now set as a Cold Drinks item — though I suspect it might be more of a feline friend than a beverage! 🐾 How else can I help you manage SmartRooti today, Boss?';

  const step2Price = continueIncompleteProductAddFromConversation(
    "Cat category is Cold Drinks",
    jokeReply,
    historyTurn1,
    ["Paratha"],
    "buzz_cat_price"
  );
  assert.ok(step2Price, "Must advance stalled wizard to PRICE card after Cold Drinks is picked");
  assert.equal(step2Price.missingField, "price");
  assert.ok(step2Price.promptReply.includes("Cold Drinks"));
  assert.ok(step2Price.promptReply.includes("selling price"));
  const pUpdate = step2Price.a2uiMessages.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const pPicker = pUpdate?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  assert.equal(pPicker?.customMode, "currency");

  // Turn 3: User provides price ₹99 -> even if AI stalls again, wizard advances to INITIAL STOCK
  const historyTurn2 = [
    ...historyTurn1,
    { role: "user", content: "Cat category is Cold Drinks" },
    { role: "assistant", content: step2Price.promptReply },
  ];
  const step3Stock = continueIncompleteProductAddFromConversation(
    "Add Cat at ₹99 (Cold Drinks category)",
    "Purr-fect price! Anything else today?",
    historyTurn2,
    ["Paratha"],
    "buzz_cat_stock"
  );
  assert.ok(step3Stock, "Must advance stalled wizard to INITIAL STOCK card after price is picked");
  assert.equal(step3Stock.missingField, "stock");
  const stUpdate = step3Stock.a2uiMessages.find((m) => "updateComponents" in m) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  const stPicker = stUpdate?.updateComponents.components.find((c) => c.component === "ChoicePicker");
  assert.equal(stPicker?.customMode, "units");

  // Turn 4: User provides 67 stock -> inferAddProductFromConversation completes ADD_PRODUCT immediately!
  const historyTurn3 = [
    ...historyTurn2,
    { role: "user", content: "Add Cat at ₹99 (Cold Drinks category)" },
    { role: "assistant", content: step3Stock.promptReply },
  ];
  const finalAction = inferAddProductFromConversation(
    "Add Cat ₹99 with 67 stock (Cold Drinks category)",
    "All done!",
    historyTurn3,
    ["Paratha"]
  );
  assert.deepEqual(finalAction, {
    type: "ADD_PRODUCT",
    name: "cat",
    price: 99,
    stock: 67,
    category: "cold drinks",
  });

  // Safety guards: does NOT fire on unrelated sales Q, cancel, or already-existing product
  assert.equal(
    continueIncompleteProductAddFromConversation(
      "How much sales today?",
      "Today's sales are ₹500.",
      historyTurn1,
      ["Paratha"]
    ),
    null
  );
  assert.equal(
    continueIncompleteProductAddFromConversation(
      "Cancel",
      "Okay, cancelled!",
      historyTurn1,
      ["Paratha"]
    ),
    null
  );
  assert.equal(
    continueIncompleteProductAddFromConversation(
      "Cat category is Cold Drinks",
      jokeReply,
      historyTurn1,
      ["cat"]
    ),
    null
  );
});

test("low-stock list ('BIG Matarsuti Kochuri') followed by 'i wanna make a new roduct dog' -> 'Set price to ₹67 for Dog' NEVER hijacks BIG Matarsuti Kochuri with UPDATE_PRICE and preserves card summary titles", () => {
  const storeContext = {
    products: [
      { id: "p1", name: "BIG Matarsuti Kochuri", price: 7, stock: 30, category: "frozen" },
      { id: "p2", name: "Dalpuri", price: 10, stock: 40, category: "frozen" },
      { id: "p3", name: "ReadyMade Roti", price: 15, stock: 10, category: "fresh" },
      { id: "p4", name: "Roll Base", price: 12, stock: 33, category: "frozen" },
    ],
    recentBills: [],
    otherCosts: [],
    totalRevenueToday: 0,
    billsCountToday: 0,
  };

  const historyFromScreenshots: Array<{ role: "user" | "assistant"; content: string }> = [
    { role: "user", content: "Which products are low on stock or out of stock right now?" },
    {
      role: "assistant",
      content:
        "There are 4 products running low on stock (<=5 for non-frozen, <=50 for frozen items):\n1. **BIG Matarsuti Kochuri** - Stock: 30\n2. **Dalpuri** - Stock: 40\n3. **ReadyMade Roti** - Stock: 10\n4. **Roll Base** - Stock: 33\n\nAll other products are well-stocked, and 0 products are completely out of stock. Would you like to restock any of these items?",
    },
    { role: "user", content: "i wanna make a new roduct dog" },
    {
      role: "assistant",
      content:
        "To add **Dog** as a new product, we need the missing details. What should be the selling price for Dog?",
    },
  ];

  const replyTurn3 =
    "Got it! Dog selling price is set to ₹67. What should be the initial stock quantity for Dog?";

  // 1. Draft detects "dog" with price 67 even with the typo "roduct" and earlier low-stock list
  const draft = extractPendingProductAddDraft(
    "Set price to ₹67 for Dog",
    replyTurn3,
    historyFromScreenshots,
    storeContext.products.map((p) => p.name)
  );
  assert.ok(draft);
  assert.equal(draft.name.toLowerCase(), "dog");
  assert.equal(draft.price, 67);
  assert.equal(draft.stock, undefined);

  // 2. inferClientActionFromTurn MUST return null (NOT UPDATE_PRICE for BIG Matarsuti Kochuri!)
  const inferred = inferClientActionFromTurn(
    "Set price to ₹67 for Dog",
    replyTurn3,
    storeContext,
    historyFromScreenshots
  );
  assert.equal(inferred, null, "Must NEVER emit bogus UPDATE_PRICE for BIG Matarsuti Kochuri");

  // 3. Because effectiveAction is null, synthesizeA2uiQuickPickFromReply produces INITIAL STOCK card for Dog
  const stockCard = synthesizeA2uiQuickPickFromReply(
    replyTurn3,
    "Set price to ₹67 for Dog",
    storeContext,
    "buzz_dog_stock",
    [
      "Which products are low on stock or out of stock right now?",
      "i wanna make a new roduct dog",
      "Set price to ₹67 for Dog",
    ]
  );
  assert.ok(stockCard && stockCard.length === 3);
  assert.equal(getA2uiCardSummaryTitle(stockCard), "Choose stock quantity");

  // 4. Legitimate price update on an existing catalog item STILL works when explicitly requested
  const legitUpdate = inferClientActionFromTurn(
    "Change price of Dalpuri to ₹15",
    "Ready to update Dalpuri price to ₹15.",
    storeContext,
    []
  );
  assert.ok(legitUpdate);
  assert.equal(legitUpdate.type, "UPDATE_PRICE");
  assert.equal(legitUpdate.productName, "Dalpuri");
  assert.equal(legitUpdate.newPrice, 15);
});

test("buzzA2uiCatalog registers all 25 components and hydrates rich analytical dashboard (Grid, KpiCard, Chart, Table, ProgressBar, Alert, Accordion, titled Modal) in MessageProcessor", () => {
  const registeredNames = Array.from(buzzA2uiCatalog.components.keys());
  for (const required of [
    "Card",
    "Column",
    "Row",
    "Grid",
    "KpiCard",
    "ProgressBar",
    "Alert",
    "Accordion",
    "Table",
    "Chart",
    "MetricRow",
    "Modal",
    "Tabs",
    "ChoicePicker",
    "Slider",
    "TextField",
    "DateTimeInput",
    "CheckBox",
    "Button",
    "Badge",
    "Text",
    "List",
    "Divider",
    "Icon",
    "Image",
  ]) {
    assert.ok(
      registeredNames.includes(required),
      `Expected ${required} to be registered in buzzA2uiCatalog`
    );
  }

  const normalized = normalizeA2uiEnvelopes([
    {
      version: "v0.9",
      createSurface: { surfaceId: "rich_dash", catalogId: BUZZ_A2UI_CATALOG_ID },
    },
    {
      version: "v0.9",
      updateComponents: {
        surfaceId: "rich_dash",
        components: [
          {
            id: "root",
            component: "Card",
            kicker: "ANALYTICS",
            title: "Store Pulse",
            icon: "sales",
            tone: "indigo",
            child: "col",
          },
          {
            id: "col",
            component: "Column",
            children: ["kpi_grid", "sales_chart", "stock_prog", "inv_table", "acc", "tip_alert", "detail_modal"],
          },
          { id: "kpi_grid", component: "Grid", columns: 2, children: ["k1", "k2"] },
          {
            id: "k1",
            component: "KpiCard",
            label: "Today Revenue",
            value: "₹6,420",
            delta: "+14%",
            trend: "up",
            tone: "emerald",
            icon: "rupee",
          },
          {
            id: "k2",
            component: "KpiCard",
            label: "Low Stock",
            value: "4 items",
            tone: "amber",
            icon: "warning",
          },
          {
            id: "sales_chart",
            component: "BarChart",
            title: "Revenue by Category",
            xKey: "category",
            valuePrefix: "₹",
            series: [{ key: "revenue", label: "Revenue", tone: "indigo" }],
            data: [
              { category: "Fresh", revenue: 3200 },
              { category: "Frozen", revenue: 2100 },
              { category: "Cold Drinks", revenue: 1120 },
            ],
          },
          {
            id: "stock_prog",
            component: "ProgressBar",
            label: "Catalog Stock Health",
            value: 78,
            max: 100,
            tone: "emerald",
          },
          {
            id: "inv_table",
            component: "Table",
            title: "Low Stock Breakdown",
            columns: [
              { key: "name", label: "Item" },
              { key: "stock", label: "Stock", align: "right", format: "number" },
              { key: "status", label: "Status", format: "badge" },
            ],
            rows: [
              { name: "ReadyMade Roti", stock: 10, status: "Low" },
              { name: "Dalpuri", stock: 40, status: "Watch" },
            ],
          },
          {
            id: "acc",
            component: "Accordion",
            items: [{ title: "Restock Notes", badge: "2 tips", child: "acc_body", defaultOpen: true }],
          },
          { id: "acc_body", component: "Text", text: "Order Roti before 4 PM." },
          {
            id: "tip_alert",
            component: "Alert",
            tone: "warning",
            title: "Evening Rush",
            message: "Frozen items move fastest after 6 PM.",
          },
          { id: "modal_btn_txt", component: "Text", text: "Inspect Details" },
          {
            id: "modal_btn",
            component: "Button",
            child: "modal_btn_txt",
            variant: "default",
            tone: "indigo",
            action: { event: { name: "open_modal" } },
          },
          { id: "modal_body", component: "Text", text: "Full breakdown inside dialog." },
          {
            id: "detail_modal",
            component: "Modal",
            title: "Category Breakdown",
            size: "lg",
            trigger: "modal_btn",
            content: "modal_body",
          },
        ],
      },
    },
  ]);

  assert.equal(isAnalyticalOrInformationalA2ui(normalized), true);

  const processor = new MessageProcessor([buzzA2uiCatalog], async () => {}, {
    version: "v0.9",
    reportErrorsOnly: true,
  });
  processor.processMessages(normalized as unknown as A2uiMessage[]);

  const surface = processor.model.getSurface("rich_dash");
  assert.ok(surface, "Surface rich_dash should hydrate in MessageProcessor");
  assert.equal(surface.componentsModel.get("sales_chart")?.type, "Chart");
  assert.equal(surface.componentsModel.get("inv_table")?.type, "Table");
  assert.equal(surface.componentsModel.get("kpi_grid")?.type, "Grid");
  assert.equal(surface.componentsModel.get("k1")?.type, "KpiCard");
  assert.equal(surface.componentsModel.get("stock_prog")?.type, "ProgressBar");
  assert.equal(surface.componentsModel.get("tip_alert")?.type, "Alert");
  assert.equal(surface.componentsModel.get("acc")?.type, "Accordion");
  assert.equal((surface.componentsModel.get("detail_modal")?.properties as any)?.title, "Category Breakdown");
  assert.equal((surface.componentsModel.get("detail_modal")?.properties as any)?.size, "lg");
});

test("normalizeA2uiEnvelopes enforces component count cap (80), cycle/depth pruning (12), and strips unsafe Image URLs", () => {
  // 1. Cycle + excessive depth + unsafe javascript: URL
  const cyclicAndDeep: Array<Record<string, unknown>> = [
    { id: "root", component: "Column", children: ["c1", "bad_img"] },
    { id: "c1", component: "Column", children: ["root", "d1"] }, // direct cycle back to root!
    { id: "bad_img", component: "Image", url: "javascript:alert(1)" },
  ];
  for (let d = 1; d <= MAX_A2UI_NESTING_DEPTH + 4; d++) {
    cyclicAndDeep.push({
      id: `d${d}`,
      component: "Column",
      children: d < MAX_A2UI_NESTING_DEPTH + 4 ? [`d${d + 1}`] : [],
    });
  }

  const safeNorm = normalizeA2uiEnvelopes([
    { updateComponents: { surfaceId: "guard_1", components: cyclicAndDeep } },
  ]);
  const upd = safeNorm.find((e) => "updateComponents" in e) as any;
  assert.ok(upd);
  const c1 = upd.updateComponents.components.find((c: any) => c.id === "c1");
  assert.ok(!c1.children.includes("root"), "Cyclic child reference back to root must be pruned");
  const badImg = upd.updateComponents.components.find((c: any) => c.id === "bad_img");
  assert.equal(badImg.url, "", "Unsafe javascript: image URL must be stripped");

  // Node beyond MAX_A2UI_NESTING_DEPTH must be pruned from its parent
  const deepParent = upd.updateComponents.components.find(
    (c: any) => c.id === `d${MAX_A2UI_NESTING_DEPTH - 1}`
  );
  assert.ok(deepParent);
  assert.equal(deepParent.children.length, 0, "Children deeper than MAX_A2UI_NESTING_DEPTH must be pruned");

  // 2. Oversized component array capped at MAX_A2UI_COMPONENTS_PER_SURFACE (80)
  const manyComps = [
    {
      id: "root",
      component: "Column",
      children: Array.from({ length: 100 }, (_, i) => `t_${i}`),
    },
    ...Array.from({ length: 100 }, (_, i) => ({
      id: `t_${i}`,
      component: "Text",
      text: `Row ${i}`,
    })),
  ];
  const capped = normalizeA2uiEnvelopes([
    { updateComponents: { surfaceId: "cap_80", components: manyComps } },
  ]);
  const cappedUpd = capped.find((e) => "updateComponents" in e) as any;
  assert.equal(cappedUpd.updateComponents.components.length, MAX_A2UI_COMPONENTS_PER_SURFACE);
});

test("buildA2uiFallbackLeadIn and buildA2uiReadableSummary prevent blank top text and empty Listen/Copy payloads", () => {
  // 1. Exact scenario from user's screenshot: bare "Select Analytics Report" ChoicePicker card
  const interactiveEnvelopes = normalizeA2uiEnvelopes([
    {
      version: "v0.9",
      createSurface: { surfaceId: "analytics_pick", catalogId: BUZZ_A2UI_CATALOG_ID },
    },
    {
      version: "v0.9",
      updateComponents: {
        surfaceId: "analytics_pick",
        components: [
          {
            id: "root",
            component: "Card",
            kicker: "ANALYTICS",
            title: "Select Analytics Report",
            subtitle: "Choose a report timeframe to view detailed insights",
            child: "col",
          },
          { id: "col", component: "Column", children: ["picker", "btn"] },
          {
            id: "picker",
            component: "ChoicePicker",
            variant: "mutuallyExclusive",
            options: [
              { label: "Weekly Sales", value: "weekly", hint: "Past 7 days" },
              { label: "Monthly Sales", value: "monthly", hint: "Past 30 days" },
              { label: "Custom", value: "custom" },
            ],
            value: ["weekly"],
          },
          { id: "btn_txt", component: "Text", text: "View Report" },
          { id: "btn", component: "Button", child: "btn_txt", variant: "primary" },
        ],
      },
    },
  ]);

  const leadIn = buildA2uiFallbackLeadIn(interactiveEnvelopes);
  assert.equal(leadIn, "Please select Analytics Report below:");

  const summary = buildA2uiReadableSummary(interactiveEnvelopes);
  assert.ok(summary.includes("Select Analytics Report"));
  assert.ok(summary.includes("Choose a report timeframe to view detailed insights"));
  assert.ok(summary.includes("Weekly Sales"));
  assert.ok(summary.includes("Monthly Sales"));

  // 2. Analytical dashboard card -> natural overview lead-in and KPI readable summary
  const analyticalEnvelopes = normalizeA2uiEnvelopes([
    {
      version: "v0.9",
      createSurface: { surfaceId: "profit_30d", catalogId: BUZZ_A2UI_CATALOG_ID },
    },
    {
      version: "v0.9",
      updateComponents: {
        surfaceId: "profit_30d",
        components: [
          {
            id: "root",
            component: "Card",
            title: "Profit & Revenue",
            child: "grid",
          },
          { id: "grid", component: "Grid", columns: 2, children: ["k1", "k2"] },
          { id: "k1", component: "KpiCard", label: "Revenue", value: "₹42,800" },
          { id: "k2", component: "KpiCard", label: "Net Profit", value: "₹14,200" },
        ],
      },
    },
  ]);

  assert.equal(
    buildA2uiFallbackLeadIn(analyticalEnvelopes),
    "Here's your **Profit & Revenue** overview:"
  );
  const kpiSummary = buildA2uiReadableSummary(analyticalEnvelopes);
  assert.ok(kpiSummary.includes("Revenue: ₹42,800"));
  assert.ok(kpiSummary.includes("Net Profit: ₹14,200"));
});

test("normalizeA2uiEnvelopes self-heals buttonless ChoicePicker cards ('Category for ghop ghop') with a reachable Confirm button and routes selection cleanly", () => {
  const buttonlessEnvelopes = [
    {
      version: "v0.9",
      createSurface: {
        surfaceId: "cat_ghop_1",
        catalogId: BUZZ_A2UI_CATALOG_ID,
      },
    },
    {
      version: "v0.9",
      updateComponents: {
        surfaceId: "cat_ghop_1",
        components: [
          {
            id: "root",
            component: "Card",
            kicker: "NEW PRODUCT",
            title: "Category for ghop ghop",
            subtitle: "Please pick the store category",
            child: "col",
          },
          { id: "col", component: "Column", children: ["cat_pick"] },
          {
            id: "cat_pick",
            component: "ChoicePicker",
            label: "Category",
            variant: "mutuallyExclusive",
            options: [
              { label: "Fresh", value: "fresh" },
              { label: "Frozen", value: "frozen" },
              { label: "Cold Drinks", value: "cold drinks" },
            ],
            value: { path: "/form/category" },
          },
        ],
      },
    },
    {
      version: "v0.9",
      updateDataModel: {
        surfaceId: "cat_ghop_1",
        value: { form: { category: ["frozen"] } },
      },
    },
  ];

  const normalized = normalizeA2uiEnvelopes(buttonlessEnvelopes);
  const upd = normalized.find((e) => "updateComponents" in e) as
    | { updateComponents: { components: Array<Record<string, unknown>> } }
    | undefined;
  assert.ok(upd, "Expected normalized updateComponents envelope");

  const comps = upd.updateComponents.components;
  const col = comps.find((c) => c.id === "col");
  const btn = comps.find((c) => c.component === "Button") as
    | { id: string; variant?: string; fullWidth?: boolean; action?: { event?: { name?: string; context?: Record<string, unknown> } } }
    | undefined;

  assert.ok(btn, "Expected auto-attached Confirm Button");
  assert.equal(btn.variant, "primary");
  assert.equal(btn.fullWidth, true);
  assert.ok(Array.isArray(col?.children) && col.children.includes(btn.id), "Confirm Button must be inside Column.children");
  assert.equal(btn.action?.event?.name, "choose_category");
  assert.equal(btn.action?.event?.context?.productName, "ghop ghop");
  assert.deepEqual(btn.action?.event?.context?.category, { path: "/form/category" });

  // Verify real @a2ui/web_core MessageProcessor with buzzA2uiCatalog accepts it cleanly
  const processor = new MessageProcessor([buzzA2uiCatalog], async () => {}, {
    version: "v0.9",
  });
  processor.processMessages(normalized as unknown as A2uiMessage[]);
  const surface = processor.model.getSurface("cat_ghop_1");
  assert.ok(surface, "Surface cat_ghop_1 must exist in MessageProcessor");
  const resolvedCategory = surface.dataModel.get("/form/category");
  assert.deepEqual(resolvedCategory, ["frozen"]);

  // Verify clicking Confirm routes cleanly into a natural follow-up turn
  const routed = classifyAndValidateA2uiAction(
    {
      name: btn.action!.event!.name!,
      surfaceId: "cat_ghop_1",
      sourceComponentId: btn.id,
      context: {
        ...btn.action!.event!.context,
        category: resolvedCategory,
      },
    },
    { isRealAdmin: true, storeContext: { products: [] } }
  );
  assert.equal(routed.kind, "agent_followup");
  if (routed.kind === "agent_followup") {
    assert.equal(routed.prompt, "Put ghop ghop in Frozen category");
  }

  // Also test when model omits BOTH Button AND updateDataModel -> default selection injected
  const noDataNormalized = normalizeA2uiEnvelopes(buttonlessEnvelopes.slice(0, 2));
  const autoData = noDataNormalized.find((e) => "updateDataModel" in e) as
    | { updateDataModel: { path?: string; value?: unknown } }
    | undefined;
  assert.ok(autoData, "Expected default updateDataModel envelope when none was emitted");
  assert.equal(autoData.updateDataModel.path, "/form/category");
  assert.deepEqual(autoData.updateDataModel.value, ["fresh"]);
});

test("synthesizeA2uiQuickPickFromReply stays silent on read-only low-stock/out-of-stock lookups even when ending with a restock offer or mentioning long product names", () => {
  const storeContext = {
    products: [
      { id: "p1", name: "Dalpuri", price: 5, stock: 40, category: "frozen" },
      { id: "p2", name: "Roll Base", price: 8, stock: 42, category: "frozen" },
      { id: "p3", name: "BIG Matarsuti Kochuri", price: 15, stock: 0, category: "frozen" },
    ],
  };

  const exactScreenshotReply = [
    "Out of Stock (0 units):",
    "• BIG Matarsuti Kochuri: 0 units remaining (₹15 sell / ₹11 buy)",
    "",
    "Low Stock (<= 50 units for frozen items):",
    "• Dalpuri: 40 units remaining (₹5 sell / ₹3.5 buy)",
    "• Roll Base: 42 units remaining (₹8 sell / ₹6 buy)",
    "",
    "Would you like to restock any of these items right now?",
  ].join("\n");

  const card = synthesizeA2uiQuickPickFromReply(
    exactScreenshotReply,
    "Which products are low on stock or out of stock right now?",
    storeContext
  );
  assert.equal(
    card,
    undefined,
    "Read-only low-stock lookup must NOT trigger 'How many units to add to BIG Matarsuti Kochuri?'"
  );
});

test("Buzz AI speed & stream guards preserve follow-up history, shrink read-only store prompts, and stream regular markdown cleanly", () => {
  // 1. Standalone general questions take fast path; follow-ups preserve history
  assert.equal(isFastGeneralQuestion("yo"), true);
  assert.equal(isFastGeneralQuestion("what is 12 + 15?"), true);
  assert.equal(isFastGeneralQuestion("why?"), false);
  assert.equal(isFastGeneralQuestion("explain more"), false);
  assert.equal(isFastGeneralQuestion("what about yesterday?"), false);

  // 2. Read-only inventory Q&A skips massive A2UI catalog & uses 1024-token budget
  const readOnlyPayload = buildGeminiChatPayload(
    "What products are low in stock?",
    [],
    {
      appVersion: "1.4.7",
      products: [
        { id: "p1", name: "Paratha", price: 20, stock: 3, category: "fresh" },
        { id: "p2", name: "Dalpuri", price: 30, stock: 45, category: "frozen" },
      ],
      currentUser: {
        uid: "owner_1",
        displayName: "Suman",
        email: "suman.das.199972@gmail.com",
        isAdmin: true,
        isSuperAdmin: true,
        role: "Admin",
      },
    },
    []
  );
  assert.equal(readOnlyPayload.generationConfig.maxOutputTokens, 1024);
  const readOnlySys = readOnlyPayload.systemInstruction.parts[0].text;
  assert.ok(readOnlySys.length < 2500, `Expected compact read-only system prompt, got ${readOnlySys.length} chars`);
  assert.ok(!readOnlySys.includes("FULL COMPONENT CATALOG"));

  // 3. Streaming sanitizer hides partial A2UI/action fences without stalling ordinary code snippets
  const regularSnippet = "Use this note:\n```txt\nParatha: ₹20";
  assert.ok(stripStreamingJsonTail(regularSnippet).includes("Paratha: ₹20"));
  const partialA2ui = 'Here are your items:\n```a2ui\n{"version":"v0.9"';
  assert.equal(stripStreamingJsonTail(partialA2ui), "Here are your items:");
});

