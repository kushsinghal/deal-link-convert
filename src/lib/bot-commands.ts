export const X_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export const BOT_COMMANDS = [
  { command: "start", description: "Welcome and available commands" },
  { command: "menu", description: "Show the command menu" },
  { command: "help", description: "Command help and examples" },
  { command: "radhe", description: "Connect this chat for affiliate conversion" },
  { command: "connect", description: "Connect using your private pairing code" },
  { command: "tweets", description: "X accounts looked up in the last 7 days" },
  { command: "xsearch", description: "Find X accounts: /xsearch keywords" },
  { command: "style", description: "Link look: /style label or /style link" },
  { command: "status", description: "Keys and source health (connected chats)" },
];
export const BOT_HELP = "DealLoot menu\n\n/start — Welcome\n/menu or /help — All commands\n/Radhe — Connect this chat for affiliate links\n/connect <code> — Connect with a pairing code\n/tweets — Pick an X account looked up in this chat in the past 7 days\n/tweets @handle 7 — Read up to 7 public X posts from the past 7 days\n/xsearch keywords — Find up to 7 public X accounts and tap one to fetch posts\n/style label or /style link — Show converted links as @Flipkart or as the https link (private chat)\n/status — Converter keys and source health (connected chats)\n\nOnce connected, send up to 10 shop links or deal text to convert them. Website and bot use the same store routes. Tweet lookup does not subscribe, import deals or convert the returned posts.";
