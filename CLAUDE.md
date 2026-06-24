# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

AI RSS Node is a self-hosted web app that fetches RSS feeds, filters articles using AI (Codex CLI or Gemini API), and posts results to Discord. The UI is a visual node-graph editor where users wire together `feed` → `filter` → `discord` nodes.

## Commands

```bash
npm install   # Install dependencies
npm start     # Start server on http://localhost:3000
```

There are no tests, build steps, or linters configured. Manual testing is done through the browser UI or `curl`.

## Architecture

The entire application is two files:

- **`server.mjs`** — Express server handling config I/O, RSS fetching, LLM calls, Discord posting, and SSE streaming. ~422 lines, ES modules.
- **`public/index.html`** — Single-page app with embedded CSS and JS. Renders the node canvas editor and live flow panel. ~513 lines, vanilla JS.

### Request Flow

```
Frontend (canvas editor)
    │
    ├── GET /api/config      → load node graph state
    ├── POST /api/config     → save node graph state
    └── GET /api/run (SSE)   → trigger processing, stream results back
                                      │
                              For each enabled filter node:
                              1. Fetch articles from connected feed nodes (rss-parser)
                              2. Call LLM (Codex CLI via child_process or Gemini REST API)
                              3. Post PASSED articles to connected discord nodes (webhook)
                              4. Emit SSE event per step → frontend Live Flow panel
```

### Configuration Split

Config is stored in two files that the server merges on load and splits on save:

- **`config.json`** — node graph structure, engine choice. Git-tracked.
- **`config.local.json`** — `geminiApiKey` and `webhookUrl` per Discord node. Git-ignored (secrets).
- **`seen.json`** — set of article URLs already processed. Git-ignored. Prevents re-processing on subsequent runs.

When saving, `server.mjs:122-164` strips secret fields from the in-memory config and writes them to `config.local.json`, writing the rest to `config.json`.

### Node Graph Model

Three node types connected by directed edges:

```javascript
// Feed node
{ id, type: "feed", x, y, name, enabled, url, limit }

// Filter node
{ id, type: "filter", x, y, name, enabled, prompt, limit }

// Discord node
{ id, type: "discord", x, y, name, enabled, channel, webhookUrl }

// Edge
{ from: nodeId, to: nodeId }
```

Graph traversal (`server.mjs:272-276`) is bidirectional — it finds neighbors regardless of edge direction to walk from filter→feeds and filter→discord nodes.

### LLM Integration

Both engines expect the model to reply with `"判定: PASSED"` or `"判定: REJECTED"` followed by `"要約:"` with bullet-point summary (`server.mjs:328-336`).

- **Codex**: shells out via `child_process.exec` to the `codex` CLI
- **Gemini**: HTTPS POST to `generativelanguage.googleapis.com`

### Frontend Canvas

The node editor (`public/index.html:169-509`) uses an SVG overlay for bezier-curve edges drawn over DOM-positioned node cards. Pan/zoom state is tracked in a global `view` object. Node field edits debounce auto-save to `POST /api/config` (300ms).

## Key Conventions

- ES modules throughout (`.mjs` extension, `"type": "module"` in package.json)
- camelCase for functions/variables, no TypeScript
- Config is loaded fresh from disk on each `/api/run` request (no in-memory state between runs)
- Dates are normalized to JST `"MM/DD HH:mm"` format in RSS parsing (`server.mjs:296-313`)
- The server auto-migrates legacy config format (old `genres` array) to the graph format on startup
