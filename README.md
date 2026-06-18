# ⚡ AI RSS Node

RSS フィードを **AI で要約・フィルタリング** し、条件に合った記事だけを **Discord に自動投稿** するセルフホスト型の Web ツールです。

「AIニュース」「ARグラス」など複数の**ジャンル**を作り、ジャンルごとに *トピックフィルター・フィード・Discord 投稿先* を個別に管理できます。Run を押すと、有効なすべてのジャンルが順番に処理されます。

---

## ✨ 主な機能

- 🗂 **複数ジャンル管理** — ジャンルごとにフィルター / RSS フィード / Discord Webhook を個別設定
- 🤖 **2 種類の AI エンジン** — Codex（ChatGPT Plus の CLI）または Gemini API（無料枠あり）を切り替え
- 🎯 **自然言語フィルター** — 「AI に関する技術ニュースのみ」のように日本語で条件を指定するだけ
- 📝 **自動要約・翻訳** — 各記事を AI が判定（PASSED / REJECTED）し、日本語で 2〜3 行に要約（英語記事は翻訳）
- 💬 **Discord 連携** — 通過した記事をジャンルごとの Webhook に投稿
- 📡 **リアルタイム表示** — SSE（Server-Sent Events）で処理状況をブラウザに逐次配信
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

1. 右上の **エンジン** を選択（Codex / Gemini）
   - Gemini を選ぶと API キー入力欄が表示されます
2. 左の **「＋ ジャンルを追加」** でジャンルを作成
3. 中央パネルで、選択中ジャンルの設定を入力
   - **ジャンル名** — 一覧での表示名
   - **トピックフィルター** — 通したい記事の条件を自然言語で（例:「AR グラスに関連する話題のみ」）
   - **Discord Webhook** — 通過記事の投稿先（空なら投稿しない）
   - **RSS フィード** — 取得元の URL と取得件数（Limit）
4. 右上の **▶ Run** を押すと、有効なジャンルを順に処理し、結果が右パネルに表示されます

> 設定は入力するたびに自動保存されます。ジャンル / フィードは ● ボタンで有効・無効を切り替えられます。

---

## ⚙️ 設定ファイルの構成

設定は 2 つのファイルに分かれています。

### `config.json`（Git で追跡 / 共有可）

エンジン種別・Gemini モデル・ジャンル（フィルターとフィード）など、**機密でない設定**を保存します。

```jsonc
{
  "engine": "codex",
  "geminiModel": "gemini-2.5-flash",
  "genres": [
    {
      "id": "ai-news",
      "name": "AIニュース",
      "enabled": true,
      "topicFilter": "AI・人工知能に関連する技術的なニュース",
      "feeds": [
        { "name": "OpenAI Blog", "url": "https://openai.com/blog/rss.xml", "limit": 5, "enabled": true }
      ]
    }
  ]
}
```

### `config.local.json`（Git 管理外 / 各環境ローカル）

**API キーと Discord Webhook URL** を保存します。`.gitignore` で除外されているため、リポジトリには含まれません。Webhook はジャンルの `id` をキーに紐付きます。

```jsonc
{
  "geminiApiKey": "",
  "webhooks": {
    "ai-news": "https://discord.com/api/webhooks/..."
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
│   └── index.html      # フロントエンド（ジャンル / フィード / 結果の UI）
├── config.json         # 共有可能な設定（Git 追跡）
├── config.local.json   # シークレット（Git 除外）
├── package.json
└── .gitignore
```

## 🧩 仕組み

```
RSS フィード ──▶ rss-parser で取得
                     │
                     ▼
           各記事を AI が判定・要約（Codex / Gemini）
                     │ PASSED のみ
                     ▼
             ジャンルごとの Discord Webhook へ投稿
                     │
                     ▼
        SSE でブラウザにリアルタイム表示
```

---

## 📜 ライセンス

個人利用を想定したプロジェクトです。
