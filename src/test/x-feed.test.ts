import { describe, expect, it, vi } from "vitest";
import { backupUrls, mapScraped, mapTweets, nitterUser, recentTweets, searchSavedXProfiles, searchXProfiles, xUsername } from "../server/x-feed.server";
import { X_RECENT_WINDOW_MS } from "../lib/bot-commands";

const cache = vi.hoisted(() => ({ findOne: vi.fn(), find: vi.fn() }));
vi.mock("../server/db.server", () => ({ mongo: async () => ({ collection: () => cache }) }));

vi.mock("@the-convocation/twitter-scraper", () => ({ Scraper: class {
  async setCookies() {}
  async *searchProfiles() {
    yield { username: "protected", isPrivate: true };
    yield { username: "Deals", name: "Deals public" };
    yield { username: "deals", name: "Duplicate" };
    for (let index = 1; index <= 8; index++) yield { username: `deals${index}` };
  }
} }));

describe("feed backups", () => {
  it("builds 5 nitter mirror backups after custom feeds", () => {
    const src = { kind: "rss", value: "https://nitter.mie.foundation/GoldDealsIndia/rss", backup_urls: ["https://example.com/feed"] };
    const list = backupUrls(src);
    expect(list[0]).toBe("https://example.com/feed");
    expect(list.slice(1)).toHaveLength(5);
    expect(list.every((u) => !u.includes("nitter.mie.foundation"))).toBe(true);
    expect(nitterUser(src.value)).toBe("GoldDealsIndia");
    expect(xUsername(src)).toBe("GoldDealsIndia");
    expect(backupUrls({ kind: "telegram", value: "deals" })).toEqual([]);
  });
  it("maps X API posts into deal items with real links and images", () => {
    const items = mapTweets({
      data: [{ id: "123", text: "Boat headset ₹999 https://t.co/a https://t.co/q", created_at: "2026-06-01T10:00:00.000Z", attachments: { media_keys: ["m1"] },
        entities: { urls: [{ url: "https://t.co/a", expanded_url: "https://www.flipkart.com/boat/p/itm1" }, { url: "https://t.co/q", expanded_url: "https://x.com/someone/status/9" }] } }],
      includes: { media: [{ media_key: "m1", url: "https://pbs.twimg.com/a.jpg" }] },
    }, "deals");
    expect(items[0]).toMatchObject({ ext_id: "123", links: ["https://www.flipkart.com/boat/p/itm1"], image: "https://pbs.twimg.com/a.jpg", post_url: "https://x.com/deals/status/123" });
    expect(items[0].text).toBe("Boat headset ₹999 https://www.flipkart.com/boat/p/itm1");
  });
  it("maps cookie-read posts and drops t.co and x.com links", () => {
    const [item] = mapScraped([{ id: "9", text: "Loot ₹199 https://t.co/abc", urls: ["https://www.flipkart.com/x/p/itm9", "https://x.com/a/status/1"], photos: [{ url: "https://pbs.twimg.com/b.jpg" }], timeParsed: new Date("2026-06-01T00:00:00Z") }], "deals");
    expect(item).toMatchObject({ ext_id: "9", links: ["https://www.flipkart.com/x/p/itm9"], image: "https://pbs.twimg.com/b.jpg", posted_at: "2026-06-01T00:00:00.000Z" });
    expect(item!.text).toBe("Loot ₹199\nhttps://www.flipkart.com/x/p/itm9");
  });
});

it("returns the first seven distinct public X profiles in search order", async () => {
  vi.stubEnv("X_AUTH_TOKEN", "test-session");
  vi.stubEnv("X_CT0", "test-csrf");
  try {
    const profiles = await searchXProfiles("deals");
    expect(profiles[0]).toEqual({ username: "deals", name: "Deals public" });
    expect(profiles.map(profile => profile.username)).toEqual(["deals", "deals1", "deals2", "deals3", "deals4", "deals5", "deals6"]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("serves a six-day-old cached snapshot but filters posts outside the seven-day window", async () => {
  const day = X_RECENT_WINDOW_MS / 7;
  const now = Date.now();
  cache.findOne.mockResolvedValueOnce({
    fetched_at: new Date(now - 6 * day).toISOString(),
    retry_after: now + day,
    items: [
      { ext_id: "fresh", posted_at: new Date(now - 6 * day).toISOString() },
      { ext_id: "expired", posted_at: new Date(now - 8 * day).toISOString() },
      { ext_id: "undated" },
    ],
  });
  expect(await recentTweets("example", 7)).toMatchObject({ cached: true, stale: true, items: [{ ext_id: "fresh" }] });
});

it("ranks saved handles and deduplicates the same X account saved as an RSS mirror", async () => {
  cache.find.mockReturnValueOnce({ toArray: async () => [
    { kind: "rss", value: "https://example.test/rss", name: "Tap Worthy site" },
    { kind: "x", value: "worthydeals", name: "Tap Worthy Deals" },
    { kind: "x", value: "tapworthy", name: "Tap Worthy" },
    { kind: "rss", value: "https://nitter.net/tapworthy/rss", name: "Tap Worthy mirror" },
  ] });
  expect(await searchSavedXProfiles("Tap Worthy")).toEqual([
    { username: "tapworthy", name: "Tap Worthy" },
    { username: "worthydeals", name: "Tap Worthy Deals" },
  ]);
});
