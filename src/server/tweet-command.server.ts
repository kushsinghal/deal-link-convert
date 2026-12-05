import { mongo } from "./db.server";
import { recentTweets, searchSavedXProfiles, searchXProfiles, xProfileSearchReady } from "./x-feed.server";
import { takeRateLimit } from "./rate-limit.server";
import { X_RECENT_WINDOW_MS } from "../lib/bot-commands";

type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] };
type Send = (text: string, keyboard?: Keyboard) => Promise<unknown>;
const postCounts = [1, 2, 3, 4, 5, 6, 7];
const handlePattern = /^[a-z0-9_]{1,15}$/i;
const historyPageSize = 7;
type HistoryEntry = { username: string; looked_up_at: Date };
type TweetButton = { username: string; count?: number } | { page: number };

function accountButtons(profiles: { username: string; name?: string }[]): Keyboard {
  return { inline_keyboard: profiles.map(({ username, name }) => [{ text: name ? `${name} (@${username})` : `@${username}`, callback_data: `tweets:${username}` }]) };
}

function countButtons(username: string): Keyboard {
  const buttons = postCounts.map(count => ({ text: String(count), callback_data: `tweets:${username}:${count}` }));
  return { inline_keyboard: [buttons.slice(0, 4), buttons.slice(4)] };
}

export function tweetButtonCommand(data: string): TweetButton | null {
  const page = /^tweets:history:([0-9]{1,5})$/.exec(data);
  if (page) return { page: Number(page[1]) };
  const match = /^tweets:([a-z0-9_]{1,15})(?::([1-7]))?$/i.exec(data);
  if (!match) return null;
  return match[2] ? { username: match[1]!, count: Number(match[2]) } : { username: match[1]! };
}

export function tweetMessages(result: any) {
  const header = `@${result.username} · ${result.items.length} post(s) from the past 7 days\n${result.stale ? "Cached posts — live fetch unavailable" : result.cached ? "Cached snapshot" : "Fetched"} · ${result.fetched_at}\n`;
  const chunks: string[] = [];
  let text = header;
  result.items.forEach((it: any, index: number) => {
    const id = /(?:status\/)?(\d{5,25})$/.exec(String(it.ext_id))?.[1] || /status\/(\d{5,25})/.exec(it.post_url || "")?.[1];
    const url = id ? `https://x.com/${result.username}/status/${id}` : "";
    const post = `\n${index + 1}. ${String(it.text || "").slice(0, 1800)}${String(it.text || "").length > 1800 ? "…" : ""}\n${it.posted_at || "Date unavailable"}\n${url}\n`;
    if (text.length + post.length > 3900) { chunks.push(text); text = ""; }
    text += post;
  });
  if (!result.items.length) text += "\nNo public posts from the past 7 days were available.";
  if (text) chunks.push(text);
  return chunks;
}

let active = 0;
export async function startTweetCommand(settings: any, msg: any, updateId: number, connected: boolean, send: Send, button?: TweetButton) {
  const reply = (text: string, keyboard?: Keyboard) => ({ response: { method: "sendMessage", chat_id: msg.chat.id, text, ...(keyboard ? { reply_markup: keyboard } : {}) }, task: Promise.resolve() });
  if (settings.bot_tweets_enabled !== true) return reply("Tweet lookup is currently disabled by the bot owner.");
  if (settings.bot_tweets_public === false && !connected) return reply("Tweet lookup is available to connected chats only.");
  const text = String(msg.text || "").trim();
  const search = /^\/xsearch(?:@\w+)?(?:\s+(.*))?$/i.exec(text);
  const query = search?.[1]?.trim().replace(/\s+/g, " ");
  if (search && (!query || !/^[\p{L}\p{M}\p{N} _'’.@&"-]{1,50}$/u.test(query))) return reply("Use /xsearch keywords (1–50 characters). Example: /xsearch India deals");
  const globalSearch = xProfileSearchReady();
  if (search && !globalSearch && !connected) return reply("Connect this chat to search DealLoot’s saved X feeds. Searching all of X requires the owner to configure X login on Render.");
  const match = /^\/tweets(?:@\w+)?\s+(@?[A-Za-z0-9_]{1,15})(?:\s+([1-7]))?$/i.exec(text);
  const recent = button && "page" in button ? button.page : !button && /^\/tweets(?:@\w+)?$/i.test(text) ? 0 : null;
  const account = button && "username" in button ? button : undefined;
  if (!search && recent === null && !account && !match) return reply("Use /tweets @handle 7 (choose 1 to 7), /tweets for the past 7 days of lookups, or /xsearch keywords.");
  if (account && !account.count) return reply(`How many posts from @${account.username} from the past 7 days?`, countButtons(account.username));
  const username = (account?.username || match?.[1] || "").replace(/^@/, "").toLowerCase();
  const count = account?.count || Number(match?.[2]) || settings.bot_tweets_count || 7;
  const db = await mongo();
  const bot = settings.telegram_converter_token.split(":")[0];
  const history = db.collection("telegram_tweet_history");
  const chatKey = `${bot}:${msg.chat.id}`;
  const now = new Date();
  const cutoff = new Date(+now - X_RECENT_WINDOW_MS);
  const expiresAt = new Date(+now + X_RECENT_WINDOW_MS);
  if (recent !== null) {
    let row = await history.findOne({ _id: chatKey });
    if (!row?.entries && row?.handles?.length) {
      const entries = row.handles.map((username: string) => ({ username, looked_up_at: now }));
      row = await history.findOneAndUpdate({ _id: chatKey, entries: { $exists: false } }, { $set: { entries, expires_at: expiresAt }, $unset: { handles: "" } }, { returnDocument: "after" })
        ?? await history.findOne({ _id: chatKey });
    }
    const handles: HistoryEntry[] = (row?.entries || []).filter((entry: HistoryEntry) => entry.looked_up_at >= cutoff && handlePattern.test(entry.username));
    if (!handles.length) return reply("No X accounts looked up in this chat in the past 7 days. Use /tweets @handle 7 or /xsearch keywords.");
    const page = Math.min(recent, Math.floor((handles.length - 1) / historyPageSize));
    const start = page * historyPageSize;
    const keyboard = accountButtons(handles.slice(start, start + historyPageSize));
    const navigation = [];
    if (page > 0) navigation.push({ text: "Previous", callback_data: `tweets:history:${page - 1}` });
    if (start + historyPageSize < handles.length) navigation.push({ text: "Next", callback_data: `tweets:history:${page + 1}` });
    if (navigation.length) keyboard.inline_keyboard.push(navigation);
    return reply("X accounts looked up in this chat in the past 7 days. Tap an account to choose how many posts to fetch.", keyboard);
  }
  const jobs = db.collection("telegram_tweet_jobs");
  const key = `${bot}:${updateId}`;
  try { await jobs.insertOne({ _id: key as any, status: "processing", expires_at: new Date(Date.now() + 86400e3) }); }
  catch (e: any) { if (e.code === 11000) return { response: { ok: true }, task: Promise.resolve() }; throw e; }
  const allowed = active < 2 && await takeRateLimit(`tweets-chat:${msg.chat.id}`, 3, 60e3) && await takeRateLimit("tweets-global-minute", 20, 60e3) && await takeRateLimit("tweets-global-hour", 60, 3600e3);
  if (!allowed) { await jobs.updateOne({ _id: key as any }, { $set: { status: "limited" } }); return reply("Tweet lookup is busy or its request limit was reached. Please try again later."); }
  active++;
  const task = (async () => {
    try {
      if (query) {
        const profiles = globalSearch ? await searchXProfiles(query).catch(error => {
          if (!connected) throw error;
          return [];
        }) : [];
        if (profiles.length) {
          await send(`X accounts matching “${query}”. Tap an account to choose how many posts to fetch.`, accountButtons(profiles));
        } else if (connected) {
          const saved = await searchSavedXProfiles(query);
          if (saved.length) await send(`Saved DealLoot X feeds matching “${query}”. Tap an account to choose how many posts to fetch.`, accountButtons(saved));
          else await send(`No saved DealLoot X feeds match “${query}”. Add a known X profile under Sources, or use /tweets @handle if you already know the handle.`);
        } else {
          await send(`No public X accounts found for “${query}”.`);
        }
      } else {
        const legacyEntries = { $map: { input: { $ifNull: ["$handles", []] }, in: { username: "$$this", looked_up_at: now } } };
        const otherEntries = { $filter: { input: { $ifNull: ["$entries", legacyEntries] }, cond: { $and: [
          { $ne: ["$$this.username", username] }, { $gte: ["$$this.looked_up_at", cutoff] },
        ] } } };
        await history.updateOne({ _id: chatKey }, [{ $set: {
          entries: { $concatArrays: [[{ username, looked_up_at: now }], otherEntries] }, expires_at: expiresAt,
        } }, { $unset: "handles" }], { upsert: true }).catch((error: Error) => console.warn("Tweet history update failed", error.message));
        const result = await recentTweets(username, count);
        const messages = tweetMessages(result);
        for (let i = 0; i < messages.length; i++) {
          if (i) await new Promise(r => setTimeout(r, 1100));
          await send(messages[i]!);
        }
      }
      await jobs.updateOne({ _id: key as any }, { $set: { status: "done", finished_at: new Date() } });
    } catch (e) {
      await jobs.updateOne({ _id: key as any }, { $set: { status: "failed", finished_at: new Date() } });
      await send(query ? "Could not search X accounts right now. Try again later." : "Could not read public posts for this handle right now. The feed may be unavailable, private or rate-limited. Try again later.").catch(() => {});
    } finally { active--; }
  })();
  const progress = query ? `Searching ${globalSearch ? "X" : "saved DealLoot X feeds"} for “${query}”…` : `Reading public posts from @${username} from the past 7 days…`;
  return { response: { method: "sendMessage", chat_id: msg.chat.id, text: progress }, task };
}
