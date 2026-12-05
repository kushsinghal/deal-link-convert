import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkConverterHealth, lastBackground, receiveConverter, webhookSecret } from "../server/telegram-converter.server";
import { X_RECENT_WINDOW_MS } from "../lib/bot-commands";

const fixtures = vi.hoisted(() => ({
  token: `123456:${"x".repeat(30)}`,
  history: new Map<string, { username: string; looked_up_at: Date }[]>(),
  jobs: new Set<string>(),
  search: vi.fn(),
  savedSearch: vi.fn(),
  tweets: vi.fn(),
  ready: vi.fn(),
}));

vi.mock("../server/core.server", () => ({
  getSettings: async () => ({
    telegram_converter_token: fixtures.token,
    telegram_converter_url: "https://example.test",
    telegram_converter_connected: true,
    bot_tweets_enabled: true,
    bot_tweets_public: true,
  }),
}));
vi.mock("../server/rate-limit.server", () => ({ takeRateLimit: async () => true }));
vi.mock("../server/x-feed.server", () => ({
  recentTweets: fixtures.tweets,
  searchXProfiles: fixtures.search,
  searchSavedXProfiles: fixtures.savedSearch,
  xProfileSearchReady: fixtures.ready,
}));
vi.mock("../server/db.server", () => ({
  mongo: async () => ({ collection: (name: string) => {
    if (name === "telegram_tweet_history") return {
      findOne: async ({ _id }: { _id: string }) => ({ entries: fixtures.history.get(_id) }),
      updateOne: async ({ _id }: { _id: string }, pipeline: any) => {
        const [entries, filter] = pipeline[0].$set.entries.$concatArrays;
        const [{ $ne: [, username] }, { $gte: [, cutoff] }] = filter.$filter.cond.$and;
        const prior = (fixtures.history.get(_id) || []).filter(entry => entry.username !== username && entry.looked_up_at >= cutoff);
        fixtures.history.set(_id, [...entries, ...prior]);
      },
    };
    if (name === "telegram_tweet_jobs") return {
      insertOne: async ({ _id }: { _id: string }) => {
        if (fixtures.jobs.has(_id)) throw Object.assign(new Error("duplicate"), { code: 11000 });
        fixtures.jobs.add(_id);
      },
      updateOne: async () => ({}),
    };
    if (name === "telegram_converter_chats") return { findOne: async ({ _id }: { _id: string }) => _id === "123456:3" ? {} : null };
    throw new Error(`Unexpected collection ${name}`);
  } }),
}));

const sent: { method: string; body: any }[] = [];
const webhook = "https://example.test/api/public/telegram/converter";
let updateId = 0;

beforeEach(() => {
  sent.length = 0;
  fixtures.jobs.clear();
  fixtures.history.clear();
  fixtures.ready.mockReturnValue(true);
  fixtures.search.mockReset();
  fixtures.savedSearch.mockReset();
  fixtures.tweets.mockReset();
  vi.stubEnv("SESSION_SECRET", "test-secret-for-telegram-x-lookup");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const method = url.split("/").at(-1)!;
    sent.push({ method, body: JSON.parse(String(init.body)) });
    const result = method === "getWebhookInfo" ? { url: webhook, allowed_updates: ["message", "channel_post"] } : true;
    return Response.json({ ok: true, result });
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function update(text: string, chatId = 1, data?: string, id = ++updateId) {
  const message = { message_id: 1, chat: { id: chatId, type: "private" }, text };
  const body = data ? { callback_query: { id: "callback", data, message: { ...message, from: { is_bot: true } } } } : { message };
  const request = new Request(webhook, { headers: { "x-telegram-bot-api-secret-token": webhookSecret(fixtures.token) } });
  const response = await receiveConverter(request, { update_id: id, ...body });
  await lastBackground;
  return response.json();
}

it("finds accounts, accepts account and count buttons, and remembers the selected handle in its chat", async () => {
  fixtures.search.mockResolvedValue([{ username: "dealfinder", name: "Deal Finder" }]);
  fixtures.tweets.mockResolvedValue({ username: "dealfinder", items: [{ ext_id: "12345", text: "A deal" }], fetched_at: "today" });

  await update("/xsearch India deals");
  expect(fixtures.search).toHaveBeenCalledWith("India deals");
  const profile = sent.find(entry => entry.method === "sendMessage")?.body.reply_markup.inline_keyboard[0][0];
  expect(profile).toEqual({ text: "Deal Finder (@dealfinder)", callback_data: "tweets:dealfinder" });

  const count = await update("", 1, profile.callback_data);
  expect(count.reply_markup.inline_keyboard.flat().map((button: any) => button.text)).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
  const one = count.reply_markup.inline_keyboard[0][0].callback_data;
  const id = ++updateId;
  await update("", 1, one, id);
  expect(await update("", 1, one, id)).toEqual({ ok: true });
  expect(fixtures.tweets).toHaveBeenCalledExactlyOnceWith("dealfinder", 1);
  expect(sent.some(({ method, body }) => method === "answerCallbackQuery" && body.callback_query_id === "callback")).toBe(true);
  expect((await update("/tweets")).reply_markup.inline_keyboard[0][0].callback_data).toBe("tweets:dealfinder");
  expect((await update("/tweets", 2)).text).toContain("No X accounts looked up");
});

it("keeps valid attempts, including failures, and pages through all accounts from the past week", async () => {
  const day = X_RECENT_WINDOW_MS / 7;
  fixtures.history.set("123456:1", ["one", "two", "three", "four", "five", "six", "seven", "eight", "expired"].map(username => ({
    username, looked_up_at: new Date(Date.now() - (username === "expired" ? 8 * day : 6 * day)),
  })));
  fixtures.tweets.mockResolvedValueOnce({ username: "two", items: [{ ext_id: "12345", text: "A deal" }] });
  fixtures.tweets.mockRejectedValueOnce(new Error("Feed unavailable"));
  await update("/tweets @TWO 4");
  await update("/tweets @missing 2");
  expect(fixtures.tweets).toHaveBeenNthCalledWith(1, "two", 4);
  expect(fixtures.history.get("123456:1")?.map(entry => entry.username)).toEqual(["missing", "two", "one", "three", "four", "five", "six", "seven", "eight"]);
  const first = await update("/tweets");
  expect(first.text).toContain("past 7 days");
  const second = await update("", 1, first.reply_markup.inline_keyboard.at(-1)[0].callback_data);
  expect(second.reply_markup.inline_keyboard.flat().map((button: any) => button.text)).toEqual(["@seven", "@eight", "Previous"]);
});

it("upgrades an existing webhook to receive account and count button presses", async () => {
  expect(await checkConverterHealth()).toEqual({ checked: true, ok: true });
  expect(sent.map(({ method }) => method)).toEqual(["getWebhookInfo", "setWebhook"]);
  expect(sent[1]?.body).toMatchObject({ url: webhook, allowed_updates: ["message", "channel_post", "callback_query"], drop_pending_updates: false });
});

it("uses saved feeds without X login for a connected chat and keeps them private from unconnected chats", async () => {
  fixtures.ready.mockReturnValue(false);
  fixtures.savedSearch.mockResolvedValue([{ username: "tapworthy", name: "Tap Worthy" }]);
  expect((await update("/xsearch tap worthy", 2)).text).toContain("Connect this chat");
  expect(fixtures.savedSearch).not.toHaveBeenCalled();

  expect((await update("/xsearch tap worthy", 3)).text).toContain("Searching saved DealLoot X feeds");
  expect(fixtures.search).not.toHaveBeenCalled();
  expect(fixtures.savedSearch).toHaveBeenCalledWith("tap worthy");
  const result = sent.find(entry => entry.method === "sendMessage")?.body;
  expect(result.text).toContain("Saved DealLoot X feeds");
  expect(result.reply_markup.inline_keyboard[0][0].callback_data).toBe("tweets:tapworthy");
});
