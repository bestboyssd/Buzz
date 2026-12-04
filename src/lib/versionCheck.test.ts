import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractCleanVersion,
  compareSemver,
  getInitialBundledVersion,
  GITHUB_RELEASES_FALLBACK_URL,
  getOrSetOutdatedFirstSeen,
  computeGraceState,
  parseReleaseNotes,
} from "./versionCheck";
import { extractGithubReleaseNotesFromHtml } from "../../cloudflare-worker/buzz-ai.mjs";

import pkg from "../../package.json";

describe("versionCheck utilities", () => {
  it("resolves initial bundled version to package.json version", () => {
    assert.equal(getInitialBundledVersion(), pkg.version);
  });

  it("extracts clean semver versions from tags and strings", () => {
    assert.equal(extractCleanVersion("v1.1.1"), "1.1.1");
    assert.equal(extractCleanVersion("Buzz - v1.0.0"), "1.0.0");
    assert.equal(extractCleanVersion("Release 1.2.3.4"), "1.2.3.4");
    assert.equal(extractCleanVersion(""), null);
    assert.equal(extractCleanVersion(null), null);
  });

  it("compares semantic versions accurately", () => {
    assert.equal(compareSemver("1.1.1", "1.1.0"), 1);
    assert.equal(compareSemver("1.1.0", "1.1.1"), -1);
    assert.equal(compareSemver("v1.1.1", "1.1.1"), 0);
    assert.equal(compareSemver("1.10.0", "1.2.0"), 1);
    assert.equal(compareSemver("2.0.0", "1.9.9"), 1);
  });

  it("uses a direct .apk download fallback URL instead of an HTML release page", () => {
    assert.ok(GITHUB_RELEASES_FALLBACK_URL.endsWith(".apk"));
    assert.ok(!GITHUB_RELEASES_FALLBACK_URL.endsWith("/releases/latest"));
  });

  it("parses both multi-line and inline-collapsed markdown release notes cleanly without raw ### headings", () => {
    const collapsed =
      "## Buzz v1.4.1 ### Fixes & Improvements - **Admin Panel & Buzz AI Animations**: Fixed Admin Dashboard entrance animations failing to trigger. - **Stock Batch Sync**: Updated latest batch reconciliation.";
    const parsed = parseReleaseNotes(collapsed);

    assert.deepEqual(parsed, [
      { type: "heading", text: "Fixes & Improvements" },
      {
        type: "bullet",
        text: "**Admin Panel & Buzz AI Animations**: Fixed Admin Dashboard entrance animations failing to trigger.",
      },
      {
        type: "bullet",
        text: "**Stock Batch Sync**: Updated latest batch reconciliation.",
      },
    ]);
  });

  it("extracts release notes markdown cleanly from GitHub HTML fallback when REST API is rate-limited", () => {
    const html = `
      <div class="markdown-body tmp-my-3">
        <h2>Buzz v1.4.1</h2>
        <h3>Fixes &amp; Improvements</h3>
        <ul>
          <li><strong>Admin Panel &amp; Animations</strong>: Fixed <code>Admin.tsx</code> animation replay.</li>
        </ul>
      </div>
    `;
    const extracted = extractGithubReleaseNotesFromHtml(html);
    const parsed = parseReleaseNotes(extracted);
    assert.deepEqual(parsed, [
      { type: "heading", text: "Fixes & Improvements" },
      {
        type: "bullet",
        text: "**Admin Panel & Animations**: Fixed `Admin.tsx` animation replay.",
      },
    ]);
  });

  it("preserves earliest outdated timestamp across newer release bumps and enforces lock after grace period", () => {
    const store = new Map<string, string>();
    const prevStorage = (globalThis as any).localStorage;
    (globalThis as any).localStorage = {
      get length() {
        return store.size;
      },
      key(i: number) {
        return Array.from(store.keys())[i] ?? null;
      },
      getItem(k: string) {
        return store.get(k) ?? null;
      },
      setItem(k: string, v: string) {
        store.set(k, v);
      },
      removeItem(k: string) {
        store.delete(k);
      },
    };

    try {
      const fourDaysAgo = Date.now() - 4 * 24 * 60 * 60 * 1000;
      store.set("buzz_outdated_first_seen_1.2.2", String(fourDaysAgo));

      // Even if remote release bumps to 1.2.4, earliest timestamp must not reset
      const resolvedFirstSeen = getOrSetOutdatedFirstSeen("1.2.4", "1.2.0");
      assert.equal(resolvedFirstSeen, fourDaysAgo);

      const grace = computeGraceState(resolvedFirstSeen, Date.now());
      assert.equal(grace.canPassUpdate, false);
      assert.equal(grace.remainingGraceMs, 0);

      const activeGrace = computeGraceState(Date.now() - 1000, Date.now());
      assert.equal(activeGrace.canPassUpdate, true);
    } finally {
      (globalThis as any).localStorage = prevStorage;
    }
  });
});
