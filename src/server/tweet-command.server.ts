import { mongo } from "./db.server";
import { recentTweets, searchXProfiles, xProfileSearchReady } from "./x-feed.server";
import { takeRateLimit } from "./rate-limit.server";

type Keyboard = { inline_keyboard: { text: string; callback_data: string }[][] };
type Send = (text: string, keyboard?: Keyboard) => Promise<unknown>;
const postCounts = [1, 2, 3, 4, 5, 6, 7];
const handlePattern = /^[a-z0-9_]{1,15}$/i;

function accountButtons(profiles: { username: string; name?: string }[]): Keyboard {
  return { inline_keyboard: profiles.map(({ username, name }) => [{ text: name ? `${name} (@${username})` : `@${username}`, callback_data: `tweets:${username}` }]) };
}

function countButtons(username: string): Keyboard {
  const buttons = postCounts.map(count => ({ text: String(count), callback_data: `tweets:${username}:${count}` }));
  return { inline_keyboard: [buttons.slice(0, 4), buttons.slice(4)] };
}

export function tweetButtonCommand(data: string) {
  const match = /^tweets:([a-z0-9_]{1,15})(?::([1-7]))?$/i.exec(data);
  if (!match) return null;
  return { username: match[1]!, count: match[2] ? Number(match[2]) : undefined };
}

export function tweetMessages(result: any) {
  const header = `@${result.username} · ${result.items.length} post(s)\n${result.stale ? "Older cached posts — live fetch unavailable" : result.cached ? "Cached snapshot" : "Recent posts"} · ${result.fetched_at}\n`;
  const chunks: string[] = [];
  let text = header;
  result.items.forEach((it: any, index: number) => {
    const id = /(?:status\/)?(\d{5,25})$/.exec(String(it.ext_id))?.[1] || /status\/(\d{5,25})/.exec(it.post_url || "")?.[1];
    const url = id ? `https://x.com/${result.username}/status/${id}` : "";
    const post = `\n${index + 1}. ${String(it.text || "").slice(0, 1800)}${String(it.text || "").length > 1800 ? "…" : ""}\n${it.posted_at || "Date unavailable"}\n${url}\n`;
    if (text.length + post.length > 3900) { chunks.push(text); text = ""; }
    text += post;
  });
  if (!result.items.length) text += "\nNo public posts were returned.";
  if (text) chunks.push(text);
  return chunks;
}

let active = 0;
export async function startTweetCommand(settings: any, msg: any, updateId: number, connected: boolean, send: Send, button?: NonNullable<ReturnType<typeof tweetButtonCommand>>) {
  const reply = (text: string, keyboard?: Keyboard) => ({ response: { method: "sendMessage", chat_id: msg.chat.id, text, ...(keyboard ? { reply_markup: keyboard } : {}) }, task: Promise.resolve() });
  if (settings.bot_tweets_enabled !== true) return reply("Tweet lookup is currently disabled by the bot owner.");
  if (settings.bot_tweets_public === false && !connected) return reply("Tweet lookup is available to connected chats only.");
  const text = String(msg.text || "").trim();
  const search = /^\/xsearch(?:@\w+)?(?:\s+(.*))?$/i.exec(text);
  const query = search?.[1]?.trim().replace(/\s+/g, " ");
  if (search && (!query || !/^[\p{L}\p{M}\p{N} _'’.@&"-]{1,50}$/u.test(query))) return reply("Use /xsearch keywords (1–50 characters). Example: /xsearch India deals");
  if (search && !xProfileSearchReady()) return reply("Account search is unavailable until the bot owner configures X login.");
  const match = /^\/tweets(?:@\w+)?\s+(@?[A-Za-z0-9_]{1,15})(?:\s+([1-7]))?$/i.exec(text);
  const recent = !button && /^\/tweets(?:@\w+)?$/i.test(text);
  if (!search && !recent && !button && !match) return reply("Use /tweets @handle 7 (choose 1 to 7), /tweets for recent accounts, or /xsearch keywords.");
  if (button && !button.count) return reply(`How many posts from @${button.username}?`, countButtons(button.username));
  const username = (button?.username || match?.[1] || "").replace(/^@/, "").toLowerCase();
  const count = button?.count || Number(match?.[2]) || settings.bot_tweets_count || 7;
  const db = await mongo();
  const bot = settings.telegram_converter_token.split(":")[0];
  const history = db.collection("telegram_tweet_history");
  const chatKey = `${bot}:${msg.chat.id}`;
  if (recent) {
    const row = await history.findOne({ _id: chatKey });
    const handles: string[] = (row?.handles || []).filter((handle: string) => handlePattern.test(handle)).slice(0, 7);
    return handles.length
      ? reply("Recent X accounts in this chat. Tap an account to choose how many posts to fetch.", accountButtons(handles.map(username => ({ username }))))
      : reply("No recent X accounts in this chat. Use /tweets @handle 7 or /xsearch keywords.");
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
        const profiles = await searchXProfiles(query);
        if (profiles.length) await send(`X accounts matching “${query}”. Tap an account to choose how many posts to fetch.`, accountButtons(profiles));
        else await send(`No public X accounts found for “${query}”.`);
      } else {
        const result = await recentTweets(username, count);
        if (result.items.length) {
          const otherHandles = {
            $filter: { input: { $ifNull: ["$handles", []] }, cond: { $ne: ["$$this", username] } },
          };
          await history.updateOne({ _id: chatKey }, [{ $set: {
            handles: { $slice: [{ $concatArrays: [[username], otherHandles] }, 7] },
          } }], { upsert: true }).catch((error: Error) => console.warn("Tweet history update failed", error.message));
        }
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
  return { response: { method: "sendMessage", chat_id: msg.chat.id, text: query ? `Searching X for “${query}”…` : `Reading recent public posts for @${username}…` }, task };
}
