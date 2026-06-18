import express from "express";
import Parser from "rss-parser";
import fetch from "node-fetch";
import { readFileSync, writeFileSync, existsSync } from "fs";
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(express.static(join(__dirname, "public")));

const CONFIG_PATH = join(__dirname, "config.json");
const LOCAL_CONFIG_PATH = join(__dirname, "config.local.json");

const SECRET_KEYS = ["geminiApiKey", "discordWebhookUrl"];

// ---------- デフォルト設定 ----------
const DEFAULT_CONFIG = {
  engine: "codex",
  geminiModel: "gemini-2.5-flash",
  topicFilter: "AI・人工知能に関連する技術的なニュース",
  feeds: [
    { name: "OpenAI Blog", url: "https://openai.com/blog/rss.xml", limit: 5, enabled: true },
    { name: "Google AI Blog", url: "https://blog.google/technology/ai/rss/", limit: 5, enabled: true },
    { name: "MIT Tech Review AI", url: "https://www.technologyreview.com/topic/artificial-intelligence/feed", limit: 5, enabled: true },
  ],
};

const DEFAULT_LOCAL = { geminiApiKey: "", discordWebhookUrl: "" };

function loadLocalConfig() {
  if (existsSync(LOCAL_CONFIG_PATH)) {
    return JSON.parse(readFileSync(LOCAL_CONFIG_PATH, "utf-8"));
  }
  return { ...DEFAULT_LOCAL };
}

function loadConfig() {
  const base = existsSync(CONFIG_PATH)
    ? JSON.parse(readFileSync(CONFIG_PATH, "utf-8"))
    : { ...DEFAULT_CONFIG };
  return { ...base, ...loadLocalConfig() };
}

function saveConfig(config) {
  const local = {};
  const main = {};
  for (const [key, value] of Object.entries(config)) {
    if (SECRET_KEYS.includes(key)) {
      local[key] = value;
    } else {
      main[key] = value;
    }
  }
  writeFileSync(CONFIG_PATH, JSON.stringify(main, null, 2));
  writeFileSync(LOCAL_CONFIG_PATH, JSON.stringify(local, null, 2));
}

// ---------- API: 設定の取得・保存 ----------
app.get("/api/config", (req, res) => {
  res.json(loadConfig());
});

app.post("/api/config", (req, res) => {
  saveConfig(req.body);
  res.json({ ok: true });
});

// ---------- LLM呼び出し ----------
async function callLLM(prompt, config) {
  if (config.engine === "codex") {
    const safePrompt = prompt.replace(/"/g, '\\"').replace(/\n/g, " ").slice(0, 2000);
    const result = execSync(`codex -q --full-auto "${safePrompt}"`, {
      encoding: "utf-8",
      timeout: 90000,
    });
    return result.trim();
  }

  // Gemini API
  const model = config.geminiModel || "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.geminiApiKey}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 1024 },
    }),
  });
  if (!response.ok) throw new Error(`Gemini API エラー (${response.status})`);
  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text || "";
}

// ---------- API: 実行（SSE でリアルタイム配信） ----------
app.get("/api/run", async (req, res) => {
  const config = loadConfig();

  // SSE ヘッダー
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  function send(data) {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }

  const parser = new Parser();
  const allArticles = [];

  // 1. フィード取得
  const enabledFeeds = config.feeds.filter((f) => f.enabled);
  send({ type: "status", message: `${enabledFeeds.length} 個のフィードを取得中...` });

  for (const feed of enabledFeeds) {
    try {
      const result = await parser.parseURL(feed.url);
      const articles = result.items.slice(0, feed.limit || 5);
      for (const a of articles) {
        allArticles.push({ title: a.title, link: a.link, content: a.contentSnippet || a.content || "", feedName: feed.name });
      }
      send({ type: "feed_done", name: feed.name, count: articles.length });
    } catch (err) {
      send({ type: "feed_error", name: feed.name, error: err.message });
    }
  }

  send({ type: "status", message: `合計 ${allArticles.length} 件をAIで処理中...` });

  // 2. 各記事をAI処理
  const passedArticles = [];

  for (let i = 0; i < allArticles.length; i++) {
    const article = allArticles[i];
    try {
      const prompt = `あなたはニュースフィルタリングAIです。以下の記事を分析してください。
【記事タイトル】${article.title}
【記事の説明】${(article.content || "").slice(0, 500)}
【ソース】${article.feedName}
以下のフォーマットで回答してください:
判定: PASSED または REJECTED
理由: 1行で簡潔に
要約: 日本語で2〜3行の要約（英語の記事は翻訳して要約）
判定基準: 「${config.topicFilter}」に関連する場合は PASSED、関連しない場合は REJECTED`;

      const result = await callLLM(prompt, config);
      const passed = result.includes("PASSED");

      send({
        type: "article",
        index: i + 1,
        total: allArticles.length,
        title: article.title,
        link: article.link,
        feedName: article.feedName,
        passed,
        aiResult: result,
        timestamp: new Date().toLocaleTimeString("ja-JP"),
      });

      if (passed) {
        passedArticles.push({ ...article, aiResult: result });
      }

      await new Promise((r) => setTimeout(r, config.engine === "codex" ? 2000 : 5000));
    } catch (err) {
      send({ type: "article_error", title: article.title, error: err.message });
    }
  }

  // 3. Discordに投稿
  if (config.discordWebhookUrl && passedArticles.length > 0) {
    send({ type: "status", message: `${passedArticles.length} 件をDiscordに投稿中...` });

    try {
      await fetch(config.discordWebhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content:
            `📰 **AI ニュース速報** (${new Date().toLocaleDateString("ja-JP")})\n` +
            `${passedArticles.length} 件の関連記事が見つかりました`,
        }),
      });

      for (const article of passedArticles) {
        await new Promise((r) => setTimeout(r, 500));
        await fetch(config.discordWebhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content:
              `**${article.title}**\n🔗 ${article.link}\n📌 ${article.feedName}\n\n${article.aiResult}`.slice(0, 2000),
          }),
        });
      }
      send({ type: "status", message: "✅ Discord投稿完了！" });
    } catch (err) {
      send({ type: "status", message: `⚠️ Discord投稿エラー: ${err.message}` });
    }
  }

  send({ type: "done", passed: passedArticles.length, total: allArticles.length });
  res.end();
});

// ---------- サーバー起動 ----------
const PORT = 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 AI RSS Node が起動しました！`);
  console.log(`   ブラウザで開いてください → http://localhost:${PORT}\n`);
});
