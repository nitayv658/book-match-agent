# 📚 Book Match Agent

A multi-step AI agent that finds books similar to one you loved, with full literary critic profiles for each recommendation.

## Architecture

```
Browser (public/index.html)
    │
    │  GET /recommend (SSE stream)
    ▼
Express Server (server.js :3000)
    │
    ├── Step 1: analyzeBook()      → Anthropic API
    ├── Step 2: findCandidates()   → Anthropic API + web search
    ├── Step 3: pickBest()         → Anthropic API
    └── Step 4: profileBook() x3  → Anthropic API
```

## Setup

### 1. Requirements
- Node.js 18 or later — check with `node --version`
- An Anthropic API key from [console.anthropic.com](https://console.anthropic.com)

### 2. Install dependencies
```bash
npm install
```

### 3. Add your API key
Edit the `.env` file and replace the placeholder:
```
ANTHROPIC_API_KEY=sk-ant-your-actual-key-here
```

### 4. Start the server
```bash
npm start
```

### 5. Open the app
Go to [http://localhost:3000](http://localhost:3000) in your browser.

## Usage

1. Enter a book title and author
2. Click **Run agent**
3. Watch the agent reason through 4 steps in real time
4. Get 3 profiled book recommendations
5. Click **+ Get 3 more** for additional recommendations

## How it works

| Step | What happens |
|------|-------------|
| 1 — Analyze | Extracts genre, tone, pacing, themes, prose style from your book |
| 2 — Search | Uses Anthropic's web search tool to find real verified similar books |
| 3 — Select | Picks the 3 best matches by literary feel, not just genre |
| 4 — Profile | Runs a full literary critic prompt on each book (spoiler-free) |

## Development

For auto-reload on file changes:
```bash
npm run dev
```
