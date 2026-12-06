import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  buildInAppNotificationPayload,
  inferInAppNotificationTone,
  showLocalNotification,
} from "./utils";
import {
  advanceUnifiedEventCursor,
  getUnifiedEventCursor,
  pullCloudflareEvents,
} from "./cloudflareEvents";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(String(key), String(value));
    },
    removeItem(key: string) {
      store.delete(String(key));
    },
    clear() {
      store.clear();
    },
  };
}

describe("In-App Notifications & Fresh-Install Recovery", () => {
  beforeEach(() => {
    const ls = createMemoryStorage();
    (globalThis as any).localStorage = ls;
    (globalThis as any).document = { visibilityState: "visible" };
    const listeners = new Map<string, Array<(e: any) => void>>();
    (globalThis as any).window = {
      addEventListener(type: string, fn: (e: any) => void) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (e: any) => void) {
        const list = listeners.get(type) || [];
        listeners.set(
          type,
          list.filter((item) => item !== fn)
        );
      },
      dispatchEvent(evt: any) {
        const list = listeners.get(evt?.type) || [];
        for (const fn of list) fn(evt);
        return true;
      },
    };
    if (typeof (globalThis as any).CustomEvent === "undefined") {
      (globalThis as any).CustomEvent = class CustomEvent {
        type: string;
        detail: any;
        constructor(type: string, init?: { detail?: any }) {
          this.type = type;
          this.detail = init?.detail;
        }
      };
    }
  });

  it("classifies notification tones accurately for stock, expiry, security, and confirmation alerts", () => {
    assert.equal(
      inferInAppNotificationTone("🚫 Out of Stock Alert", "Dalpuri ran out", "stock_canonical_out_of_stock_1_0"),
      "danger"
    );
    assert.equal(
      inferInAppNotificationTone("⏰ Batch Expires Tomorrow", "Lot LOT-01", "expiry_p1_LOT_01_soon_2026-11-30"),
      "expiry"
    );
    assert.equal(
      inferInAppNotificationTone("📉 Low Stock Alert", "5 left", "stock_canonical_low_stock_1_5"),
      "warning"
    );
    assert.equal(
      inferInAppNotificationTone("Notifications enabled!", "You will receive alerts", "notif_enabled_123"),
      "success"
    );
    assert.equal(
      inferInAppNotificationTone("Daily Digest Ready", "Z-Report ready", "daily_digest_2026-11-30"),
      "info"
    );
  });

  it("emits buzzInAppNotification immediately on showLocalNotification even when OS Notification API is unavailable (fresh install PWA/WebView)", async () => {
    const received: any[] = [];
    (globalThis as any).window.addEventListener("buzzInAppNotification", (e: any) => {
      received.push(e.detail);
    });

    await showLocalNotification(
      "🚫 Out of Stock Alert",
      '"Dalpuri" just ran out of stock (0 left)!',
      "/pwa-192x192.png",
      "stock_canonical_out_of_stock_dalpuri_0"
    );

    assert.equal(received.length, 1);
    assert.equal(received[0].title, "🚫 Out of Stock Alert");
    assert.equal(received[0].tone, "danger");
    assert.equal(received[0].dedupeTag, "stock_canonical_out_of_stock_dalpuri_0");

    // Same canonical tag within dedupe window must not duplicate the in-app banner
    await showLocalNotification(
      "🚫 Out of Stock Alert",
      '"Dalpuri" just ran out of stock (0 left)!',
      "/pwa-192x192.png",
      "stock_canonical_out_of_stock_dalpuri_0"
    );
    assert.equal(received.length, 1);
  });

  it("respects suppressInAppBanner for modal-backed alerts and honors user notifications=false setting unless forced", async () => {
    const received: any[] = [];
    (globalThis as any).window.addEventListener("buzzInAppNotification", (e: any) => {
      received.push(e.detail);
    });

    await showLocalNotification(
      "🔔 Admin Announcement",
      "Shop closes at 10 PM",
      "/pwa-192x192.png",
      "admin_broadcast_999999",
      { suppressInAppBanner: true }
    );
    assert.equal(received.length, 0);

    (globalThis as any).localStorage.setItem("notifications", "false");
    await showLocalNotification(
      "📉 Low Stock Alert",
      "Kachori low",
      "/pwa-192x192.png",
      "stock_canonical_low_stock_kachori_4"
    );
    assert.equal(received.length, 0);

    await showLocalNotification(
      "Notifications enabled!",
      "You will receive alerts.",
      "/pwa-192x192.png",
      "notif_enabled_test",
      { force: true }
    );
    assert.equal(received.length, 1);
    assert.equal(received[0].tone, "success");
  });

  it("builds clean payloads with fallback title and slotKey for evolving banners", () => {
    const payload = buildInAppNotificationPayload(
      "",
      "Stock synced",
      "sync_1",
      undefined,
      1700000000000,
      "slot_stock_p1"
    );
    assert.equal(payload.title, "Buzz POS Alert");
    assert.equal(payload.body, "Stock synced");
    assert.equal(payload.timestamp, 1700000000000);
    assert.equal(payload.slotKey, "slot_stock_p1");
  });

  it("seeds fresh-install Cloudflare event cursor cleanly even when server returns latestCursor=0", async () => {
    const uid = "fresh_install_user_1";
    assert.equal(getUnifiedEventCursor(uid).isFirstSeed, true);

    const originalFetch = globalThis.fetch;
    try {
      (globalThis as any).fetch = async () => ({
        ok: true,
        json: async () => ({ ok: true, latestCursor: 0, serverTime: 0, events: [] }),
      });

      const ok = await pullCloudflareEvents(uid, false, { email: "fresh@example.com" });
      assert.equal(ok, true);

      const after = getUnifiedEventCursor(uid);
      assert.equal(after.isFirstSeed, false);
      assert.ok(after.cursor > 0);
    } finally {
      globalThis.fetch = originalFetch;
    }

    advanceUnifiedEventCursor(uid, 9999999999999);
    assert.equal(getUnifiedEventCursor(uid).cursor, 9999999999999);
  });

  it("suppresses OS Notification calls when page is visible so app-open relies solely on in-app banners", async () => {
    let osNotificationCount = 0;
    const MockNotification = class {
      static permission = "granted";
      constructor() {
        osNotificationCount += 1;
      }
    };
    const prevGlobalNotif = (globalThis as any).Notification;
    (globalThis as any).Notification = MockNotification;
    (globalThis as any).window.Notification = MockNotification;

    try {
      const inAppReceived: any[] = [];
      (globalThis as any).window.addEventListener("buzzInAppNotification", (e: any) => {
        inAppReceived.push(e.detail);
      });

      (globalThis as any).document = { visibilityState: "visible" };
      await showLocalNotification(
        "🚫 Out of Stock Alert",
        "Visible app open test",
        "/pwa-192x192.png",
        "fg_test_1"
      );
      assert.equal(inAppReceived.length, 1);
      assert.equal(osNotificationCount, 0);

      (globalThis as any).document = { visibilityState: "hidden" };
      await showLocalNotification(
        "🚫 Out of Stock Alert",
        "Hidden app OS test",
        "/pwa-192x192.png",
        "bg_test_1"
      );
      await new Promise((r) => setTimeout(r, 350));
      assert.equal(osNotificationCount, 1);
    } finally {
      if (prevGlobalNotif === undefined) {
        delete (globalThis as any).Notification;
      } else {
        (globalThis as any).Notification = prevGlobalNotif;
      }
      delete (globalThis as any).window.Notification;
    }
  });
});
