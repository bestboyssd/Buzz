import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  sortAccountsAdminsFirst,
  getDefaultZReportPreset,
  resolve30DayChartAnchorDate,
  formatLastSeenLabel,
  shouldTriggerSheetUpwardDragShake,
  SHEET_HANDLE_SHAKE_KEYFRAMES,
  formatOutgoingPromptForFastLiveGemini,
  isTruncatedOrIncompleteAiReply,
  shouldEnforceForcedLogout,
} from "./adminAccountUtils";

describe("Admin User Accounts Strict Role Ordering", () => {
  it("keeps admins strictly at the top even when normal users become online or are active more recently", () => {
    const now = Date.now();
    const sorted = sortAccountsAdminsFirst(
      [
        {
          uid: "user_online_1",
          displayName: "Zoya Staff",
          email: "zoya@example.com",
          isAdmin: false,
          isOnline: true,
          lastActive: now,
          updatedAt: now,
        },
        {
          uid: "admin_offline_1",
          displayName: "Suman Admin",
          email: "suman@example.com",
          isAdmin: true,
          isOnline: false,
          lastActive: now - 3600_000,
          updatedAt: now - 3600_000,
        },
        {
          uid: "user_pin_self",
          displayName: "Aarav Staff",
          email: "aarav@example.com",
          isAdmin: false,
          isOnline: true,
          lastActive: now,
          updatedAt: now,
        },
        {
          uid: "admin_online_2",
          displayName: "Ananya Admin",
          email: "ananya@example.com",
          isAdmin: true,
          isOnline: true,
          lastActive: now,
          updatedAt: now,
        },
      ],
      "user_pin_self"
    );

    // Admins MUST always stay ahead of all non-admin users (even signed-in or online staff)
    assert.deepEqual(
      sorted.map((a) => a.uid),
      ["admin_online_2", "admin_offline_1", "user_pin_self", "user_online_1"]
    );
  });

  it("re-sorts a demoted admin below remaining admins and promotes a new admin into the top group", () => {
    const promoted = sortAccountsAdminsFirst(
      [
        { uid: "admin_1", displayName: "Beta Admin", isAdmin: true },
        { uid: "user_2", displayName: "Alpha User", isAdmin: true },
        { uid: "user_3", displayName: "Charlie Staff", isAdmin: false, isOnline: true },
      ],
      "admin_1"
    );

    assert.deepEqual(
      promoted.map((a) => a.uid),
      ["admin_1", "user_2", "user_3"]
    );
  });

  it("defaults Z-Report preset to 'yesterday' when no bills exist today and 'today' when at least one non-cancelled bill exists today", () => {
    const refNow = new Date(2026, 11, 14, 15, 30, 0).getTime(); // 14 Dec 2026 3:30 PM
    const yesterdayBillTs = new Date(2026, 11, 13, 18, 0, 0).getTime();
    const todayBillTs = new Date(2026, 11, 14, 11, 15, 0).getTime();

    assert.equal(getDefaultZReportPreset([], refNow), "yesterday");
    assert.equal(
      getDefaultZReportPreset([{ id: "b1", date: yesterdayBillTs, status: "completed" }], refNow),
      "yesterday"
    );
    assert.equal(
      getDefaultZReportPreset([{ id: "b2", date: todayBillTs, status: "cancelled" }], refNow),
      "yesterday"
    );
    assert.equal(
      getDefaultZReportPreset([{ id: "b3", date: todayBillTs, status: "completed" }], refNow),
      "today"
    );

    const anchorWithoutTodayBill = resolve30DayChartAnchorDate(
      [{ id: "b1", date: yesterdayBillTs, status: "completed" }],
      refNow
    );
    assert.equal(
      anchorWithoutTodayBill.getTime(),
      new Date(2026, 11, 13, 0, 0, 0, 0).getTime()
    );

    const anchorWithTodayBill = resolve30DayChartAnchorDate(
      [{ id: "b3", date: todayBillTs, status: "completed" }],
      refNow
    );
    assert.equal(
      anchorWithTodayBill.getTime(),
      new Date(2026, 11, 14, 0, 0, 0, 0).getTime()
    );
  });

  it("formats User Accounts last seen label as 1 min ago, 1h ago, today, yesterday, or DD/MM/YYYY", () => {
    const refNow = new Date(2026, 11, 16, 16, 0, 0).getTime(); // 16 Dec 2026 4:00 PM

    assert.equal(formatLastSeenLabel(0, refNow), "No recent activity");
    assert.equal(formatLastSeenLabel(refNow - 30_000, refNow), "Last seen 1 min ago");
    assert.equal(formatLastSeenLabel(refNow - 15 * 60_000, refNow), "Last seen 15 mins ago");
    assert.equal(formatLastSeenLabel(refNow - 60 * 60_000, refNow), "Last seen 1h ago");
    assert.equal(formatLastSeenLabel(refNow - 3 * 3600_000, refNow), "Last seen 3h ago");
    assert.equal(
      formatLastSeenLabel(new Date(2026, 11, 16, 1, 30, 0).getTime(), refNow),
      "Last seen today"
    );
    assert.equal(
      formatLastSeenLabel(new Date(2026, 11, 15, 19, 0, 0).getTime(), refNow),
      "Last seen yesterday"
    );
    assert.equal(
      formatLastSeenLabel(new Date(2026, 11, 14, 12, 0, 0).getTime(), refNow),
      "Last seen 14/12/2026"
    );
  });

  it("triggers upward sheet drag handle shake + haptics strictly when dragged above -35px and not already shaking", () => {
    assert.equal(shouldTriggerSheetUpwardDragShake(0, false), false);
    assert.equal(shouldTriggerSheetUpwardDragShake(-20, false), false);
    assert.equal(shouldTriggerSheetUpwardDragShake(-35, false), false);
    assert.equal(shouldTriggerSheetUpwardDragShake(-35.1, false), true);
    assert.equal(shouldTriggerSheetUpwardDragShake(-48, false), true);
    assert.equal(shouldTriggerSheetUpwardDragShake(-48, true), false);
    assert.deepEqual(SHEET_HANDLE_SHAKE_KEYFRAMES, {
      x: [-6, 6, -6, 6, -3, 3, 0],
      y: [-2, 2, -2, 2, 0],
    });
  });

  it("frames short playful prompts with question-target close and detects cut-off responses like 'Ha ha' or 'Pretty'", () => {
    assert.equal(
      formatOutgoingPromptForFastLiveGemini("ghop ghop"),
      "ghop ghop (Reply playfully and warmly in 1-2 complete sentences and ask how you can help with SmartRooti today?)"
    );
    assert.equal(
      formatOutgoingPromptForFastLiveGemini("add 20 luchi"),
      "add 20 luchi"
    );
    assert.equal(isTruncatedOrIncompleteAiReply("Ha ha"), true);
    assert.equal(isTruncatedOrIncompleteAiReply("Haha,"), true);
    assert.equal(
      isTruncatedOrIncompleteAiReply(
        "I was created by Susuman Das to help manage SmartRooti like a pro! 🚀\n\nPretty"
      ),
      true
    );
    // Exact screenshot case: mid-sentence cutoff after Bengali connector + dangling currency sign ₹
    assert.equal(
      isTruncatedOrIncompleteAiReply("আপনার একদম সঠিক প্রশ্ন! আমার আগের উত্তরে ভুলে ₹"),
      true
    );
    assert.equal(
      isTruncatedOrIncompleteAiReply("আপনার একদম সঠিক প্রশ্ন! আমার আগের উত্তরে ভুলে"),
      true
    );
    assert.equal(
      isTruncatedOrIncompleteAiReply("আজকের মোট খরচ হয়েছে **₹20"),
      true
    );
    // Complete Bengali and English responses should NOT be flagged as truncated
    assert.equal(
      isTruncatedOrIncompleteAiReply(
        "হ্যাঁ, আজ ১টি মাত্র খরচের রেকর্ড রয়েছে:\n- বিবরণ: PRADIP DA NAGENDRANAGAR\n- পরিমাণ: ₹২০ (ক্যাটেগরি: due)\n\nআজ মোট খরচ হয়েছে ₹২০। অন্য কোনো খরচের হিসাব বা তথ্য দেখতে চান কি?"
      ),
      false
    );
    assert.equal(
      isTruncatedOrIncompleteAiReply(
        "Ghop ghop! Ready and rolling for action at SmartRooti today. How can I help you keep things running smoothly?"
      ),
      false
    );
  });

  it("enforces global Log Out All across both regular users and admins when forcedLogoutAt > sessionStart", () => {
    // Non-admin logged in before forcedLogoutAt -> must log out
    assert.equal(
      shouldEnforceForcedLogout({
        forcedLogoutAt: 2000,
        sessionStart: 1000,
        isAdmin: false,
      }),
      true
    );
    // Admin logged in before forcedLogoutAt -> must also log out
    assert.equal(
      shouldEnforceForcedLogout({
        forcedLogoutAt: 2000,
        sessionStart: 1000,
        isAdmin: true,
      }),
      true
    );
    // Session started after forcedLogoutAt -> stays logged in
    assert.equal(
      shouldEnforceForcedLogout({
        forcedLogoutAt: 2000,
        sessionStart: 2500,
        isAdmin: true,
      }),
      false
    );
    // Already handled forcedLogoutAt prior to fresh sign-in -> stays logged in
    assert.equal(
      shouldEnforceForcedLogout({
        forcedLogoutAt: 2000,
        sessionStart: 1500,
        lastHandledForcedLogoutAt: 2000,
        isAdmin: true,
      }),
      false
    );
  });

  it("detects all-black canvas readback failures and extracts video + keyframe inlineData parts in Cloudflare Worker", async () => {
    const { isCanvasMostlyUniformBlack } = await import("./gemini/mediaAndSpeechUtils");
    const {
      extractImageInlineParts,
      buildGeminiChatPayload,
    } = await import("../../cloudflare-worker/buzz-ai.mjs");

    // 1. Mock all-black canvas context (#000000) -> must be detected as uniform black
    const blackCtx = {
      getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
    } as unknown as CanvasRenderingContext2D;
    assert.equal(isCanvasMostlyUniformBlack(blackCtx, 400, 300), true);

    // 2. Mock valid image canvas with visible pixels -> must NOT be flagged as black
    const validCtx = {
      getImageData: (x: number, y: number) => ({
        data: new Uint8ClampedArray(x > 100 && y > 100 ? [240, 180, 60, 255] : [0, 0, 0, 255]),
      }),
    } as unknown as CanvasRenderingContext2D;
    assert.equal(isCanvasMostlyUniformBlack(validCtx, 400, 300), false);

    // 3. Cloudflare Worker extractImageInlineParts supports kind: "video", kind: "video_frame", and videoFrames objects
    const sampleB64 = "A".repeat(48);
    const parts = extractImageInlineParts([
      {
        name: "clip.mp4",
        mimeType: "video/mp4",
        kind: "video",
        data: sampleB64,
      },
      {
        name: "clip.mp4 (frame 1/2 at 0.5s)",
        mimeType: "image/jpeg",
        kind: "video_frame",
        data: sampleB64,
      },
      {
        name: "clip2.mp4",
        mimeType: "video/mp4",
        kind: "video",
        videoFrames: [
          { mimeType: "image/jpeg", dataBase64: sampleB64, timestampSec: 1.2 },
        ],
      },
    ]);
    const inlineParts = parts.filter((p: { inlineData?: { mimeType: string; data: string } }) => Boolean(p.inlineData));
    assert.equal(inlineParts.length, 3);
    assert.equal(inlineParts[0].inlineData.mimeType, "video/mp4");
    assert.equal(inlineParts[1].inlineData.mimeType, "image/jpeg");
    assert.equal(inlineParts[2].inlineData.mimeType, "image/jpeg");

    // 4. buildGeminiChatPayload includes history turn attachments on follow-up questions
    const payload = buildGeminiChatPayload(
      "What is in it?",
      [
        {
          role: "user",
          content: "Here is a photo",
          attachments: [
            {
              name: "luchi.jpg",
              mimeType: "image/jpeg",
              kind: "image",
              data: sampleB64,
            },
          ],
        },
        {
          role: "assistant",
          content: "I see fresh luchi.",
        },
      ],
      { products: [], recentBills: [], otherCosts: [], totalRevenueToday: 0, billsCountToday: 0 },
      []
    );
    const firstTurnParts = payload.contents[0].parts;
    assert.equal(
      firstTurnParts.some((p: { inlineData?: { data: string } }) => p.inlineData?.data === sampleB64),
      true
    );
  });
});
