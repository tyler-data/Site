# Resume Assistant — how it fits the website workflow

Live since 2026-12-27. The chat bubble on https://tyler-data.github.io/Site/ is a real LLM chat, not just the local keyword engine.

## Architecture

```
Site chat bubble (password gate, TylerResume2026!, in-memory only)
  → POST {messages} to the Cloudflare Worker
    → Worker holds OPENROUTER_API_KEY as a secret, feeds the model the resume
      (RESUME_CONTEXT in worker.js) as its only source
    → OpenRouter free-model chain (first that answers wins, 25s timeout each):
      z-ai/glm-5.3:free → nvidia/nemotron-3-ultra-550b-a55b:free →
      google/gemma-4-31b-it:free → openrouter/free
  → reply rendered in the chat
Fallback: any Worker failure → the site's built-in local keyword engine answers instead.
```

## Accounts & locations

- Cloudflare account: tylerjrogers.data@gmail.com (created 2026-12-27; email verification was still pending at creation).
- Worker: `resume-assistant` → https://resume-assistant.tylerjrogers-data.workers.dev/
- OpenRouter: Tyler's personal account; the key in the Worker secret was created by Tyler and pasted by Tyler. Muse never sees it. Tyler chose the free tier knowing it can be flaky (2026-12-27).
- Worker source of truth: `worker.js` in this folder. The deployed copy lives in the Cloudflare dashboard — if they drift, this file wins; re-paste to update.

## Standing workflow rules (from 2026-12-27)

1. **Every site push** (the usual artifact → export → push → verify flow) also smoke-tests the Worker: POST one question with Origin https://tyler-data.github.io and confirm a 200 + real reply. If the free chain is dead, refresh the model list in worker.js against https://openrouter.ai/api/v1/models (free = prompt & completion price "0") and ask Tyler to re-paste.
2. **Resume changes** must update BOTH knowledge sources: the site's local fallback KB (in the artifact) and RESUME_CONTEXT in worker.js (then Tyler re-pastes + deploys). One without the other = inconsistent answers depending on which path answers.
3. **Never** put the phone number in RESUME_CONTEXT, the site KB, or any prompt. The Worker has never had it.
4. The API key never goes in the site source, this repo, or chat — Cloudflare secret only, entered by Tyler.
5. Password changes: update ASSISTANT_CONFIG in the site artifact AND tell Tyler; the gate is cosmetic (public source), it only keeps casual visitors out of the chat.

## If the chatbot misbehaves

- "Assistant is not configured yet" (500) → the OPENROUTER_API_KEY secret binding is missing/not deployed in the Worker.
- 502 "free models are busy" → all chain models failed/timed out; check the free catalog and refresh the chain.
- 403 → the caller Origin isn't https://tyler-data.github.io (working as designed).
- Chat answers but sounds like the old engine → the site fell back locally; test the Worker directly.
