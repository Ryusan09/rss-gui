import express from "express";
import Parser from "rss-parser";
import fetch from "node-fetch";
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "fs";
import { execSync } from "child_process";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { randomUUID } from "crypto";
import { tmpdir } from "os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(express.static(join(__dirname, "public")));

const CONFIG_PATH = join(__dirname, "config.json");
const LOCAL_CONFIG_PATH = join(__dirname, "config.local.json");
const SEEN_PATH = join(__dirname, "seen.json");

// ---------- デフォルト設定 ----------
// ノードグラフ: feed / filter / discord の 3 種類のノードを edges で接続する。
// 接続関係: feed ──▶ filter ──▶ discord
const DEFAULT_CONFIG = {
  engine: "codex",
  geminiModel: "gemini-2.5-flash",
  // 定期実行: 毎日 time(JST) に自動で Run する
  schedule: { enabled: true, time: "07:00" },
  nodes: [
    { id: "feed-openai", type: "feed", x: 120, y: 60, name: "OpenAI Blog", url: "https://openai.com/blog/rss.xml", limit: 5, enabled: true },
    { id: "feed-google", type: "feed", x: 340, y: 60, name: "Google AI Blog", url: "https://blog.google/technology/ai/rss/", limit: 5, enabled: true },
    { id: "feed-mit", type: "feed", x: 560, y: 60, name: "MIT Tech Review AI", url: "https://www.technologyreview.com/topic/artificial-intelligence/feed", limit: 5, enabled: true },
    { id: "filter-ai", type: "filter", x: 340, y: 300, name: "AIニュース", prompt: "AI・人工知能に関連する技術的なニュース", limit: 20, enabled: true },
    { id: "discord-ai", type: "discord", x: 340, y: 540, name: "AIニュース", channel: "", enabled: true },
  ],
  edges: [
    { from: "feed-openai", to: "filter-ai" },
    { from: "feed-google", to: "filter-ai" },
    { from: "feed-mit", to: "filter-ai" },
    { from: "filter-ai", to: "discord-ai" },
  ],
};

const DEFAULT_LOCAL = { geminiApiKey: "", webhooks: {} };

const SEEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30日

// seen.json の形式: { "url": "ISODate", ... }
// ロード時に TTL 切れエントリを自動削除して Map で返す
function loadSeen() {
  const raw = readJSON(SEEN_PATH, {});
  const cutoff = Date.now() - SEEN_TTL_MS;
  const map = new Map();
  for (const [url, ts] of Object.entries(raw)) {
    if (new Date(ts).getTime() >= cutoff) map.set(url, ts);
  }
  return map;
}

function saveSeen(map) {
  writeFileSync(SEEN_PATH, JSON.stringify(Object.fromEntries(map), null, 2));
}

function readJSON(path, fallback) {
  if (existsSync(path)) {
    try {
      return JSON.parse(readFileSync(path, "utf-8"));
    } catch {
      return { ...fallback };
    }
  }
  return { ...fallback };
}

// 旧形式 (genres[] / topicFilter+feeds) を nodes+edges グラフへ変換
function genresToGraph(genres, local) {
  const nodes = [];
  const edges = [];
  if (!local.webhooks) local.webhooks = {};
  let col = 0;
  for (const g of genres) {
    const baseX = 120 + col * 360;
    const filterId = g.id || randomUUID();
    nodes.push({ id: filterId, type: "filter", x: baseX, y: 300, name: g.name || "", prompt: g.topicFilter || "", limit: 20, enabled: g.enabled !== false });

    (g.feeds || []).forEach((f, i) => {
      const feedId = randomUUID();
      nodes.push({ id: feedId, type: "feed", x: baseX - 110 + i * 120, y: 60, name: f.name || "", url: f.url || "", limit: f.limit || 5, enabled: f.enabled !== false });
      edges.push({ from: feedId, to: filterId });
    });

    const hook = local.webhooks[g.id] || g.discordWebhookUrl || "";
    if (hook) {
      const dId = randomUUID();
      nodes.push({ id: dId, type: "discord", x: baseX, y: 540, name: g.name || "", channel: "", enabled: true });
      edges.push({ from: filterId, to: dId });
      local.webhooks[dId] = hook;
    }
    col++;
  }
  return { nodes, edges };
}

// schedule 設定を正規化（enabled は既定 true、time は "HH:MM" にパディング）
function normalizeSchedule(s) {
  s = s || {};
  let time = "07:00";
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.time || "");
  if (m) {
    const h = String(Math.min(23, Math.max(0, +m[1]))).padStart(2, "0");
    const mm = String(Math.min(59, Math.max(0, +m[2]))).padStart(2, "0");
    time = `${h}:${mm}`;
  }
  return { enabled: s.enabled !== false, time };
}

// 設定の正規化 + 旧フォーマットからの自動移行
function normalizeConfig(base, local) {
  const cfg = {
    engine: base.engine || "codex",
    geminiModel: base.geminiModel || "gemini-2.5-flash",
    schedule: normalizeSchedule(base.schedule),
    nodes: [],
    edges: [],
  };

  if (Array.isArray(base.nodes)) {
    cfg.nodes = base.nodes;
    cfg.edges = Array.isArray(base.edges) ? base.edges : [];
  } else {
    // 旧形式 (genres[] もしくは topicFilter+feeds) から移行
    let genres = Array.isArray(base.genres) ? base.genres : null;
    if (!genres && (base.feeds || base.topicFilter)) {
      genres = [{ id: "default", name: "デフォルト", topicFilter: base.topicFilter || "", feeds: base.feeds || [], discordWebhookUrl: local.discordWebhookUrl || "" }];
    }
    const graph = genresToGraph(genres || [], local);
    cfg.nodes = graph.nodes;
    cfg.edges = graph.edges;
  }

  // id 保証 + Webhook(シークレット)を discord ノードへ注入
  const webhooks = local.webhooks || {};
  for (const n of cfg.nodes) {
    if (!n.id) n.id = randomUUID();
    if (n.enabled === undefined) n.enabled = true;
    if (n.type === "discord") n.webhookUrl = webhooks[n.id] || "";
  }

  cfg.geminiApiKey = local.geminiApiKey || "";
  return cfg;
}

function loadConfig() {
  const base = readJSON(CONFIG_PATH, DEFAULT_CONFIG);
  const local = readJSON(LOCAL_CONFIG_PATH, DEFAULT_LOCAL);
  return normalizeConfig(base, local);
}

// 保存時にシークレット(API キー / Webhook)を config.local.json に振り分ける
function saveConfig(config) {
  const main = {
    engine: config.engine || "codex",
    geminiModel: config.geminiModel || "gemini-2.5-flash",
    schedule: normalizeSchedule(config.schedule),
    nodes: [],
    edges: [],
  };
  const local = { geminiApiKey: config.geminiApiKey || "", webhooks: {} };

  const validIds = new Set();
  for (const n of config.nodes || []) {
    const id = n.id || randomUUID();
    validIds.add(id);
    const node = {
      id,
      type: n.type,
      x: Math.round(n.x || 0),
      y: Math.round(n.y || 0),
      name: n.name || "",
      enabled: n.enabled !== false,
    };
    if (n.type === "feed") {
      node.url = n.url || "";
      node.limit = n.limit || 5;
    } else if (n.type === "filter") {
      node.prompt = n.prompt || "";
      node.limit = n.limit || 20;
    } else if (n.type === "discord") {
      node.channel = n.channel || "";
      local.webhooks[id] = n.webhookUrl || "";
    }
    main.nodes.push(node);
  }

  // 実在するノード間のエッジのみ保持
  for (const e of config.edges || []) {
    if (validIds.has(e.from) && validIds.has(e.to)) main.edges.push({ from: e.from, to: e.to });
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
  startScheduler(); // schedule 変更を即時反映
  res.json({ ok: true });
});

// ---------- LLM呼び出し ----------
async function callLLM(prompt, config) {
  if (config.engine === "codex") {
    // codex exec を非対話で実行。プロンプトは stdin で渡し(エスケープ事故防止)、
    // 最終メッセージだけを一時ファイルに出力して読み取る。
    const outFile = join(tmpdir(), `codex-${randomUUID()}.txt`);
    try {
      execSync(
        `codex exec --skip-git-repo-check --sandbox read-only --color never -o "${outFile}" -`,
        {
          input: prompt,
          encoding: "utf-8",
          timeout: 120000,
          stdio: ["pipe", "ignore", "pipe"],
        }
      );
      const out = readFileSync(outFile, "utf-8").trim();
      if (!out) throw new Error("codex から応答がありません（`codex login` でログイン済みか確認してください）");
      return out;
    } finally {
      try {
        unlinkSync(outFile);
      } catch {}
    }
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

// ---------- Discord 整形用ヘルパー ----------
// RSS アイテムからサムネイル画像 URL を抽出
function extractImage(item) {
  const enc = item.enclosure;
  if (enc && enc.url && (!enc.type || enc.type.startsWith("image"))) return enc.url;
  for (const key of ["media:content", "media:thumbnail"]) {
    const m = item[key];
    if (m) {
      const c = Array.isArray(m) ? m[0] : m;
      if (c && c["$"] && c["$"].url) return c["$"].url;
    }
  }
  const html = item["content:encoded"] || item.content || "";
  const match = /<img[^>]+src=["']([^"']+)["']/i.exec(html);
  return match ? match[1] : "";
}

// 記事公開日時を JST の "MM/DD HH:mm" 形式に
function formatJST(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return d.toLocaleString("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function domainOf(link) {
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// AI 出力から要約の箇条書きだけを取り出す
function extractSummary(aiResult) {
  const lines = (aiResult || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const bullets = lines.filter((l) => /^[-•*・]/.test(l)).map((l) => "• " + l.replace(/^[-•*・]\s*/, ""));
  if (bullets.length) return bullets.join("\n");
  // 箇条書きが無ければ 判定/理由/要約 ラベル行を除いて返す
  return lines.filter((l) => !/^(判定|理由|要約)[:：]/.test(l)).join("\n");
}

// ---------- 処理パイプライン本体（手動Run・定期Runで共用） ----------
// send(event) はイベント配信用コールバック。SSE では res.write、定期実行では console 出力。
async function runPipeline(send) {
  const config = loadConfig();
  const seen = loadSeen();
  const parser = new Parser();
  const nodes = config.nodes || [];
  const edges = config.edges || [];
  const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));

  // ノードに接続された相手ノードを取得（向きは問わない）
  const neighbors = (id) =>
    edges
      .filter((e) => e.from === id || e.to === id)
      .map((e) => byId[e.from === id ? e.to : e.from])
      .filter(Boolean);

  const filters = nodes.filter((n) => n.type === "filter" && n.enabled !== false);
  send({ type: "status", message: `${filters.length} 個のフィルターを処理します...` });

  let grandPassed = 0;
  let grandTotal = 0;

  for (const filter of filters) {
    const connected = neighbors(filter.id);
    const feeds = connected.filter((n) => n.type === "feed" && n.enabled !== false);
    const discords = connected.filter((n) => n.type === "discord" && n.enabled !== false && n.webhookUrl);

    send({ type: "genre_start", genre: filter.name });

    // 1. 接続されたフィードを取得
    send({ type: "status", message: `[${filter.name}] ${feeds.length} 個のフィードを取得中...` });

    let allArticles = [];
    for (const feed of feeds) {
      try {
        const result = await parser.parseURL(feed.url);
        const articles = result.items.slice(0, feed.limit || 5);
        for (const a of articles) {
          allArticles.push({
            title: a.title,
            link: a.link,
            content: a.contentSnippet || a.content || "",
            feedName: feed.name,
            isoDate: a.isoDate || a.pubDate || "",
            image: extractImage(a),
          });
        }
        send({ type: "feed_done", genre: filter.name, name: feed.name, count: articles.length });
      } catch (err) {
        send({ type: "feed_error", genre: filter.name, name: feed.name, error: err.message });
      }
    }

    // 既読記事をスキップ
    const beforeSkip = allArticles.length;
    allArticles = allArticles.filter((a) => !a.link || !seen.has(a.link));
    const skippedCount = beforeSkip - allArticles.length;
    if (skippedCount > 0) {
      send({ type: "skipped", genre: filter.name, count: skippedCount });
    }

    // フィルター側の上限で総件数をキャップ
    if (filter.limit && allArticles.length > filter.limit) {
      allArticles = allArticles.slice(0, filter.limit);
    }

    send({ type: "status", message: `[${filter.name}] 合計 ${allArticles.length} 件をAIで処理中...` });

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
要約:
- （記事内容を日本語で簡潔に。各行を「- 」で始める3点程度の箇条書き。英語記事は翻訳する）
判定基準: 「${filter.prompt}」に関連する場合は PASSED、関連しない場合は REJECTED`;

        const result = await callLLM(prompt, config);
        const passed = result.includes("PASSED");
        grandTotal++;
        if (passed) grandPassed++;
        if (article.link) seen.set(article.link, new Date().toISOString());

        send({
          type: "article",
          genre: filter.name,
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
        send({ type: "article_error", genre: filter.name, title: article.title, error: err.message });
      }
    }

    // 3. 接続された各 Discord ノードへ投稿（記事ごとに埋め込みカードで送信）
    if (discords.length && passedArticles.length > 0) {
      send({ type: "status", message: `[${filter.name}] ${passedArticles.length} 件をDiscordに投稿中...` });

      for (const discord of discords) {
        try {
          for (const article of passedArticles) {
            await new Promise((r) => setTimeout(r, 500));

            const footerParts = [
              article.feedName,
              formatJST(article.isoDate) ? `${formatJST(article.isoDate)} JST` : "",
              domainOf(article.link),
            ].filter(Boolean);

            const embed = {
              title: (article.title || "").slice(0, 256),
              url: article.link,
              color: 0x57f287, // Discord グリーン
              description: extractSummary(article.aiResult).slice(0, 4000),
              footer: { text: footerParts.join(" / ").slice(0, 2048) },
            };
            if (article.isoDate && !isNaN(new Date(article.isoDate))) {
              embed.timestamp = new Date(article.isoDate).toISOString();
            }
            if (article.image) embed.thumbnail = { url: article.image };

            await fetch(discord.webhookUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                username: filter.name || undefined,
                embeds: [embed],
              }),
            });
          }
          send({ type: "status", message: `[${filter.name}] ✅ Discord投稿完了！` });
        } catch (err) {
          send({ type: "status", message: `[${filter.name}] ⚠️ Discord投稿エラー: ${err.message}` });
        }
      }
    }

    saveSeen(seen);
    send({ type: "genre_done", genre: filter.name, passed: passedArticles.length, total: allArticles.length });
  }

  send({ type: "done", passed: grandPassed, total: grandTotal });
}

// ---------- API: 実行（SSE でリアルタイム配信） ----------
app.get("/api/run", async (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  try {
    await runPipeline(send);
  } catch (err) {
    send({ type: "status", message: "⚠️ エラー: " + err.message });
  }
  res.end();
});

// ---------- API: 既読リセット ----------
app.delete("/api/seen", (req, res) => {
  saveSeen(new Map());
  res.json({ ok: true });
});

// ---------- 定期実行スケジューラ ----------
const pad2 = (n) => String(n).padStart(2, "0");

// 定期Run のイベントをコンソールに要約出力（SSE の代わり）
function consoleSend(evt) {
  switch (evt.type) {
    case "status": console.log("   " + evt.message); break;
    case "genre_start": console.log(`▶ [${evt.genre}]`); break;
    case "feed_error": console.log(`   ⚠️ フィード取得失敗 [${evt.name}]: ${evt.error}`); break;
    case "article": console.log(`   ${evt.passed ? "✅ PASSED " : "—  REJECTED"} ${evt.title}`); break;
    case "article_error": console.log(`   ⚠️ 記事処理エラー: ${evt.error}`); break;
    case "done": console.log(`✅ 定期Run完了: ${evt.passed}/${evt.total} 件が PASSED`); break;
  }
}

async function runScheduled() {
  const ts = new Date().toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
  console.log(`\n⏰ [${ts}] 定期Run を開始します`);
  try {
    await runPipeline(consoleSend);
  } catch (err) {
    console.error(`⚠️ 定期Run でエラー: ${err.message}`);
  }
}

// 次に hour:minute(JST) を迎えるまでのミリ秒
function msUntilJST(hour, minute) {
  const now = new Date();
  const jstNow = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Tokyo" }));
  const next = new Date(jstNow);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= jstNow.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - jstNow.getTime();
}

let scheduleTimer = null;
// config の schedule に従って次回 Run を 1 回だけ予約。実行後に翌日分を再予約する。
function startScheduler() {
  if (scheduleTimer) { clearTimeout(scheduleTimer); scheduleTimer = null; }
  const { schedule } = loadConfig();
  if (!schedule || schedule.enabled === false) {
    console.log("⏰ 定期Run: 無効");
    return;
  }
  const [h, m] = schedule.time.split(":").map(Number);
  const delay = msUntilJST(h, m);
  const hrs = Math.floor(delay / 3600000);
  const mins = Math.round((delay % 3600000) / 60000);
  console.log(`⏰ 定期Run: 毎日 ${pad2(h)}:${pad2(m)} JST に実行（次回まで約 ${hrs}時間${mins}分）`);
  scheduleTimer = setTimeout(async () => {
    await runScheduled();
    startScheduler(); // 翌日分を再予約（設定を読み直す）
  }, delay);
}

// ---------- サーバー起動 ----------
const PORT = 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 AI RSS Node が起動しました！`);
  console.log(`   ブラウザで開いてください → http://localhost:${PORT}\n`);
  startScheduler();
});
