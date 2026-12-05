import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkConverterHealth, lastBackground, receiveConverter, webhookSecret } from "../server/telegram-converter.server";

const fixtures = vi.hoisted(() => ({
  token: `123456:${"x".repeat(30)}`,
  history: new Map<string, string[]>(),
  jobs: new Set<string>(),
  search: vi.fn(),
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
  xProfileSearchReady: fixtures.ready,
}));
vi.mock("../server/db.server", () => ({
  mongo: async () => ({ collection: (name: string) => {
    if (name === "telegram_tweet_history") return {
      findOne: async ({ _id }: { _id: string }) => ({ handles: fixtures.history.get(_id) }),
      updateOne: async ({ _id }: { _id: string }, pipeline: any) => {
        const [{ $concatArrays: [handles, filter] }, limit] = pipeline[0].$set.handles.$slice;
        const username = filter.$filter.cond.$ne[1];
        const prior = (fixtures.history.get(_id) || []).filter(handle => handle !== username);
        fixtures.history.set(_id, [...handles, ...prior].slice(0, limit));
      },
    };
    if (name === "telegram_tweet_jobs") return {
      insertOne: async ({ _id }: { _id: string }) => {
        if (fixtures.jobs.has(_id)) throw Object.assign(new Error("duplicate"), { code: 11000 });
        fixtures.jobs.add(_id);
      },
      updateOne: async () => ({}),
    };
    if (name === "telegram_converter_chats") return { findOne: async () => null };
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
  expect((await update("/tweets", 2)).text).toContain("No recent X accounts");
});

it("accepts direct counts, moves an existing handle to the front, and excludes empty results", async () => {
  fixtures.history.set("123456:1", ["one", "two", "three", "four", "five", "six", "seven"]);
  fixtures.tweets.mockResolvedValueOnce({ username: "two", items: [{ ext_id: "12345", text: "A deal" }] });
  fixtures.tweets.mockResolvedValueOnce({ username: "missing", items: [] });
  await update("/tweets @TWO 4");
  await update("/tweets @missing 2");
  expect(fixtures.tweets).toHaveBeenNthCalledWith(1, "two", 4);
  expect(fixtures.history.get("123456:1")).toEqual(["two", "one", "three", "four", "five", "six", "seven"]);
});

it("upgrades an existing webhook to receive account and count button presses", async () => {
  expect(await checkConverterHealth()).toEqual({ checked: true, ok: true });
  expect(sent.map(({ method }) => method)).toEqual(["getWebhookInfo", "setWebhook"]);
  expect(sent[1]?.body).toMatchObject({ url: webhook, allowed_updates: ["message", "channel_post", "callback_query"], drop_pending_updates: false });
});
