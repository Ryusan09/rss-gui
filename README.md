# ⚡ AI RSS Node

RSS フィードを **AI で要約・フィルタリング** し、条件に合った記事だけを **Discord に自動投稿** するセルフホスト型の Web ツールです。

**ノードベースのビジュアルエディタ**で、`フィード → フィルター → Discord` をドラッグ＆接続して情報の流れを組み立てられます。Run を押すと、有効なすべてのフィルターがグラフに沿って順番に処理されます。

---

## ✨ 主な機能

- 🕸 **ノードグラフ編集** — フィード / フィルター / Discord の各ノードをキャンバスに配置し、線で繋いでフローを構築。パン・ズーム・ドラッグ移動に対応
- 🤖 **2 種類の AI エンジン** — Codex（ChatGPT Plus の CLI）または Gemini API（無料枠あり）を切り替え
- 🎯 **自然言語フィルター** — 「AI に関する技術ニュースのみ」のように日本語で条件を指定するだけ
- 📝 **自動要約・翻訳** — 各記事を AI が判定（PASSED / REJECTED）し、日本語で 2〜3 行に要約（英語記事は翻訳）
- 💬 **Discord 連携** — フィルターに接続した Discord ノードの Webhook へ、通過記事を **埋め込みカード**（リンク付きタイトル・箇条書き要約・サムネイル画像・媒体名/日時/ドメインのフッター）で投稿（複数接続可）
- ⏰ **定期実行** — 毎日指定時刻（JST、既定 07:00）に自動で Run。ツールバーの ⏰ で ON/OFF と時刻を設定（サーバー起動中に有効）
- 📊 **Live Flow** — SSE（Server-Sent Events）で処理状況をブラウザに逐次配信
- 💾 **Export / Import** — 構成を JSON ファイルで書き出し・読み込み
- 🔐 **シークレット分離** — API キーと Webhook URL はローカル専用ファイルに保存し、Git にコミットされません

---

## 🚀 セットアップ

### 1. 必要なもの

- [Node.js](https://nodejs.org/) 18 以上
- AI エンジンのどちらか
  - **Codex**: ChatGPT Plus と [`codex` CLI](https://github.com/openai/codex)（`codex` コマンドが PATH に通っていること）
  - **Gemini**: [Google AI Studio](https://aistudio.google.com/app/apikey) で取得した API キー
- （任意）Discord の Webhook URL

### 2. インストール

```bash
git clone https://github.com/Ryusan09/rss-gui.git
cd rss-gui
npm install
```

### 3. 起動

```bash
npm start
```

ブラウザで **http://localhost:3000** を開きます。

---

## 🖥 使い方

1. ツールバーの **エンジン** を選択（codex / gemini）
   - Gemini を選ぶと API キーとモデルの入力欄が表示されます
2. ツールバーの **📡 RSS / 🛠 Filter / 💬 Discord** でノードを追加
3. ノードの **下の端子（出力）から相手ノードへドラッグ**して接続
   - `フィード → フィルター`、`フィルター → Discord` の順に繋ぎます
   - 接続線をクリックすると削除できます
4. 各ノードのフィールドを編集
   - **フィード**: Name / Feed URL / Limit（取得件数）
   - **フィルター**: Name / Prompt（通す条件を自然言語で）/ 最新何件まで
   - **Discord**: Name / Channel（メモ）/ Webhook URL
5. ツールバーの **▶ Run** で、有効なフィルターをグラフに沿って処理。結果は **📊 Live Flow** に流れます

> 設定は編集のたびに自動保存されます。各ノードの ● ボタンで有効・無効、🗑 で削除できます。
> キャンバスは背景ドラッグでパン、マウスホイール（または左下の ＋ / －）でズームします。

---

## ⚙️ 設定ファイルの構成

設定は 2 つのファイルに分かれています。

### `config.json`（Git で追跡 / 共有可）

エンジン種別・Gemini モデル・ノードグラフ（ノードと接続）など、**機密でない設定**を保存します。

```jsonc
{
  "engine": "codex",
  "geminiModel": "gemini-2.5-flash",
  "schedule": { "enabled": true, "time": "07:00" },  // 毎日この時刻(JST)に自動Run
  "nodes": [
    { "id": "feed-openai", "type": "feed",   "x": 120, "y": 60,  "name": "OpenAI Blog", "url": "https://openai.com/blog/rss.xml", "limit": 5, "enabled": true },
    { "id": "filter-ai",   "type": "filter", "x": 340, "y": 300, "name": "AIニュース", "prompt": "AI・人工知能に関連する技術的なニュース", "limit": 20, "enabled": true },
    { "id": "discord-ai",  "type": "discord","x": 340, "y": 540, "name": "AIニュース", "channel": "", "enabled": true }
  ],
  "edges": [
    { "from": "feed-openai", "to": "filter-ai" },
    { "from": "filter-ai",   "to": "discord-ai" }
  ]
}
```

`x` / `y` はキャンバス上の座標です。`edges` がノード同士の接続（情報の流れ）を表します。

### `config.local.json`（Git 管理外 / 各環境ローカル）

**API キーと Discord Webhook URL** を保存します。`.gitignore` で除外されているため、リポジトリには含まれません。Webhook は Discord ノードの `id` をキーに紐付きます。

```jsonc
{
  "geminiApiKey": "",
  "webhooks": {
    "discord-ai": "https://discord.com/api/webhooks/..."
  }
}
```

> サーバーは読み込み時に両ファイルをマージし、保存時にシークレットを自動で `config.local.json` 側へ振り分けます。UI からは通常どおりすべての項目を編集できます。

---

## 🔐 セキュリティ

- API キーと Webhook URL は **`config.local.json` にのみ** 保存され、Git にはコミットされません。
- リポジトリを clone した直後は `config.local.json` が存在しないため、初回起動時にサーバーが空の状態で生成します。UI から各キーを入力してください。
- Webhook URL が漏れた場合は、Discord 側でその Webhook を削除・再生成してください。

---

## 🗂 ファイル構成

```
rss-gui/
├── server.mjs          # Express サーバー（API・SSE・AI 呼び出し・Discord 投稿）
├── public/
│   └── index.html      # フロントエンド（ノードエディタ / Live Flow）
├── config.json         # 共有可能な設定（ノードグラフ・Git 追跡）
├── config.local.json   # シークレット（Git 除外）
├── package.json
└── .gitignore
```

## 🧩 仕組み

```
[feed] [feed] [feed]      ← 接続されたフィードを rss-parser で取得
   \     |     /
    ▼    ▼    ▼
     [ filter ]           ← 各記事を AI が判定・要約（Codex / Gemini）
         │  PASSED のみ
         ▼
     [ discord ]          ← 接続された Discord Webhook へ投稿
         │
         ▼
   Live Flow (SSE)        ← ブラウザにリアルタイム表示
```

各 **filter** ノードについて、接続された **feed** から記事を集め、AI で判定し、接続された **discord** へ投稿します。フィルターには複数のフィード／複数の Discord を接続できます。

---

## 📜 ライセンス

個人利用を想定したプロジェクトです。
