import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const API_KEY = process.env.ANTHROPIC_API_KEY;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Helpers ───────────────────────────────────────────────────

const sleep = ms => new Promise(r => setTimeout(r, ms));

function extractJSON(raw, requiredKeys = []) {
  const clean = raw.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  const preferObject = requiredKeys.length > 0 && requiredKeys.every(k => isNaN(k));

  const objStart = clean.indexOf('{'); const objEnd = clean.lastIndexOf('}');
  const arrStart = clean.indexOf('['); const arrEnd = clean.lastIndexOf(']');

  const tryObj = () => {
    if (objStart !== -1 && objEnd > objStart) {
      try { return JSON.parse(clean.slice(objStart, objEnd + 1)); } catch (_) {}
    }
    return null;
  };
  const tryArr = () => {
    if (arrStart !== -1 && arrEnd > arrStart) {
      try { return JSON.parse(clean.slice(arrStart, arrEnd + 1)); } catch (_) {}
    }
    return null;
  };

  const parsed = preferObject ? (tryObj() || tryArr()) : (tryArr() || tryObj());
  if (!parsed) throw new Error('Could not parse JSON from: ' + raw.slice(0, 200));

  if (requiredKeys.length > 0) {
    const target = Array.isArray(parsed) ? parsed[0] : parsed;
    const missing = requiredKeys.filter(k => !target[k] || (Array.isArray(target[k]) && target[k].length === 0));
    if (missing.length > 0) {
      throw new Error(`Missing keys: ${missing.join(', ')}. Got: ${Object.keys(target).join(', ')}`);
    }
  }
  return parsed;
}

async function callClaude(messages, system, maxTokens = 500, tools = null) {
  const body = {
    model: 'claude-sonnet-4-20250514',
    max_tokens: maxTokens,
    system,
    messages
  };
  if (tools) { body.tools = tools; body.tool_choice = { type: 'auto' }; }

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `API error ${res.status}`);
  }
  return res.json();
}

// ── STEP 1: Analyze input book ────────────────────────────────

const ANALYZE_KEYS = ['genre', 'tone', 'pacing', 'driven_by', 'themes', 'prose_style'];

async function analyzeBook(title, author) {
  const system = `You are a literary analyst. Return ONLY a JSON object with NO markdown, NO extra text.
Exact keys required:
  "genre": short string e.g. "epic science fiction"
  "tone": short string e.g. "dark and political"
  "pacing": exactly "fast-paced" or "slow-burn"
  "driven_by": exactly "plot" or "character"
  "themes": array of 3-5 short strings
  "prose_style": exactly "dense" or "clean"
Example: {"genre":"epic science fiction","tone":"dark and political","pacing":"slow-burn","driven_by":"character","themes":["power","religion","ecology"],"prose_style":"dense"}`;

  for (let attempt = 0; attempt < 3; attempt++) {
    const data = await callClaude(
      [{ role: 'user', content: `Analyze this book, return ONLY the JSON object: "${title}"${author ? ` by ${author}` : ''}` }],
      system, 300
    );
    const raw = data.content.find(b => b.type === 'text')?.text || '';
    try {
      const start = raw.indexOf('{'); const end = raw.lastIndexOf('}');
      if (start === -1 || end === -1) throw new Error('No JSON object found');
      const parsed = JSON.parse(raw.slice(start, end + 1));

      const result = {
        genre:       parsed.genre || parsed.Genre || parsed.literary_genre || '',
        tone:        parsed.tone  || parsed.Tone  || parsed.mood || parsed.atmosphere || '',
        pacing:      parsed.pacing || parsed.pace || '',
        driven_by:   parsed.driven_by || parsed.drivenBy || parsed.narrative_focus || '',
        themes:      parsed.themes || parsed.Themes || parsed.main_themes || [],
        prose_style: parsed.prose_style || parsed.proseStyle || parsed.prose || parsed.writing_style || ''
      };

      if (!Array.isArray(result.themes)) {
        result.themes = String(result.themes).split(/[,;]/).map(s => s.trim()).filter(Boolean);
      }
      if (!['fast-paced', 'slow-burn'].includes(result.pacing)) {
        result.pacing = result.pacing.toLowerCase().includes('fast') ? 'fast-paced' : 'slow-burn';
      }
      if (!['plot', 'character'].includes(result.driven_by)) {
        result.driven_by = result.driven_by.toLowerCase().includes('char') ? 'character' : 'plot';
      }
      if (!['dense', 'clean'].includes(result.prose_style)) {
        result.prose_style = result.prose_style.toLowerCase().includes('dense') ? 'dense' : 'clean';
      }

      const missing = ANALYZE_KEYS.filter(k => !result[k] || (Array.isArray(result[k]) && result[k].length === 0));
      if (missing.length > 0) throw new Error(`Missing: ${missing.join(', ')}`);
      return result;
    } catch (e) {
      if (attempt === 2) throw new Error(`Book analysis failed: ${e.message}`);
      await sleep(3000);
    }
  }
}

// ── STEP 2: Find candidates via web search ────────────────────

async function findCandidates(title, author, analysis, exclude) {
  const excludeNote = exclude.length ? ` Exclude: ${exclude.join(', ')}.` : '';
  const system = `Book recommender. Search web then return ONLY a JSON array of 5 objects with keys: title, author, reason. No markdown.${excludeNote}`;
  const userMsg = `5 books similar to "${title}"${author ? ` by ${author}` : ''} (${analysis.genre}, ${analysis.tone}, ${analysis.pacing}, themes: ${analysis.themes.slice(0, 3).join(', ')}). Search then return JSON array.`;

  const tools = [{ type: 'web_search_20250305', name: 'web_search' }];
  let messages = [{ role: 'user', content: userMsg }];

  for (let i = 0; i < 3; i++) {
    const data = await callClaude(messages, system, 600, tools);

    if (data.stop_reason === 'tool_use') {
      const toolUses = data.content.filter(b => b.type === 'tool_use');
      messages.push({ role: 'assistant', content: toolUses });
      const toolResults = toolUses.map(tu => ({
        type: 'tool_result',
        tool_use_id: tu.id,
        content: 'Done. Return the JSON array only.'
      }));
      messages.push({ role: 'user', content: toolResults });
      await sleep(2000);
      continue;
    }

    const textBlock = data.content.find(b => b.type === 'text');
    if (textBlock?.text.includes('"title"')) {
      try { return extractJSON(textBlock.text, ['title', 'author', 'reason']); } catch (e) { console.warn('findCandidates parse error:', e.message); }
    }

    messages.push({ role: 'assistant', content: data.content });
    messages.push({ role: 'user', content: 'Return ONLY the JSON array now.' });
    await sleep(2000);
  }
  throw new Error('Could not get candidate books from search');
}

// ── STEP 3: Pick best 3 ───────────────────────────────────────

async function pickBest(inputTitle, candidates) {
  const system = `Literary matchmaker. Pick 3 best matches by feel, tone, reading experience. Return ONLY a JSON array of 3 objects with keys: title, author. No markdown.`;
  const data = await callClaude(
    [{ role: 'user', content: `Input: "${inputTitle}". Candidates: ${JSON.stringify(candidates.map(c => ({ t: c.title, a: c.author })))}. Pick best 3.` }],
    system, 150
  );
  const raw = data.content.find(b => b.type === 'text')?.text || '';
  return extractJSON(raw, ['title', 'author']);
}

// ── STEP 4: Profile each book ─────────────────────────────────

async function profileBook(title, author) {
  const system = `Expert literary critic. Spoiler-free book profile. Return ONLY a JSON object with keys: vibe, comparisons, structure, environment. Each value max 60 words. No markdown. No spoilers.`;
  const data = await callClaude(
    [{ role: 'user', content: `Profile: "${title}" by ${author}` }],
    system, 500
  );
  const raw = data.content.find(b => b.type === 'text')?.text || '';
  return extractJSON(raw, ['vibe', 'comparisons', 'structure', 'environment']);
}

// ── SSE endpoint ──────────────────────────────────────────────

app.get('/recommend', async (req, res) => {
  const { title, author } = req.query;
  const exclude = req.query.exclude ? JSON.parse(req.query.exclude) : [];

  if (!title) { return res.status(400).json({ error: 'title is required' }); }
  if (!API_KEY || API_KEY === 'sk-ant-your-key-here') {
    return res.status(500).json({ error: 'ANTHROPIC_API_KEY not set in .env' });
  }

  // Set up SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    // Step 1
    send('log', { state: 'active', text: `Analyzing "${title}"...` });
    const analysis = await analyzeBook(title, author);
    send('log', { state: 'done', text: `Genre: ${analysis.genre} · Tone: ${analysis.tone} · Pacing: ${analysis.pacing} · Themes: ${analysis.themes.slice(0, 3).join(', ')}` });

    // Step 2
    await sleep(4000);
    send('log', { state: 'active', text: 'Searching the web for similar books...' });
    const candidates = await findCandidates(title, author, analysis, exclude);
    send('log', { state: 'done', text: `Found ${candidates.length} candidate books` });

    // Step 3
    await sleep(4000);
    send('log', { state: 'active', text: 'Selecting the 3 best literary matches...' });
    const best = await pickBest(title, candidates);
    send('log', { state: 'done', text: `Selected: ${best.map(b => b.title).join(' · ')}` });

    // Step 4
    await sleep(4000);
    send('log', { state: 'active', text: 'Writing expert profiles for each book...' });
    const profiled = [];
    for (const book of best) {
      const profile = await profileBook(book.title, book.author);
      profiled.push({ ...book, profile });
      send('log', { state: 'active', text: `Profiled: ${book.title}` });
      await sleep(4000);
    }
    send('log', { state: 'done', text: 'All profiles complete' });

    send('result', { books: profiled, inputTitle: title, inputAuthor: author });
    send('done', {});

  } catch (e) {
    send('log', { state: 'error', text: `Error: ${e.message}` });
    send('error', { message: e.message });
  }

  res.end();
});

app.listen(PORT, () => {
  console.log(`\n📚 Book Match Agent running at http://localhost:${PORT}`);
  console.log(`   API key: ${API_KEY ? '✓ loaded' : '✗ MISSING — set ANTHROPIC_API_KEY in .env'}\n`);
});
