// Resume Assistant proxy — Cloudflare Worker
// Sits between Tyler's GitHub Pages site and OpenRouter so the API key
// never appears in the public website source.
//
// Setup (Cloudflare dashboard):
//   1. Create a Worker, replace its code with this file, Deploy.
//   2. Worker -> Settings -> Variables and Secrets -> Add:
//        Name:  OPENROUTER_API_KEY   (type: Secret)
//        Value: the dedicated OpenRouter key created for this website.
//   3. Tell Muse the Worker URL (https://<name>.<subdomain>.workers.dev)
//      and the site gets wired to it.

const ALLOWED_ORIGIN = "https://tyler-data.github.io";
// Free models rotate in/out of OpenRouter's catalog without notice, so the
// Worker tries this chain in order and uses the first model that answers
// with real content. If every model fails, the site falls back gracefully.
const MODELS = [
  "z-ai/glm-5.3:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-31b-it:free",
  "openrouter/free",
];
const PER_MODEL_TIMEOUT_MS = 25_000;
const MAX_USER_CHARS = 500;
const MAX_HISTORY = 8;

const RESUME_CONTEXT = `
Tyler Rogers — Manager of Data Operations at Omnicom Media Group (OMD), New York City.
Email: tylerjrogers.data@gmail.com. LinkedIn: linkedin.com/in/tyler-data.
About 8 years in data operations, business intelligence, and analytics.

EXPERIENCE
- Omnicom Media Group (OMD) — Manager, Data Operations (Sep 2026 - Present). Data operations
  leadership for media data: pipelines, reporting quality, and BI delivery.
- Kona Labs — Principal Consultant (Oct 2025 - Present). Consulting on LLM deployment,
  analytics, and branding. Projects: a real estate investment portfolio dashboard (Power BI,
  automated pipelines from a vendor system (Yardi) into SQL Server) and a GenAI social media
  content workflow (custom LLM staging product imagery into generated environments; delivered
  to the CMO).
- Datana — Senior Data Engineer (Jul 2026 - Aug 2026).
- First American Title — Senior Business Systems Analyst (Jun 2025 - Oct 2025). Corporate BSA
  work: requirements, systems analysis, and data-driven process improvement.
- Solvenna — Senior Consultant (Jul 2022 - Jun 2025). Client BI and data consulting, including
  Microsoft Fabric and Azure work.
- Henry Schein — Data Analyst (Oct 2021 - Jul 2022).
- RE/MAX Sparrow Realty — (May 2020 - Oct 2021). Real estate data and operations.
- Bespoke Real Estate — (Aug 2018 - May 2020).

EDUCATION
- St. Joseph's College — BS Business Administration, emphasis in Economics.

SKILLS
Tableau (11 public dashboards), SQL, Python, Power BI, Microsoft Fabric, Azure, data
pipelines/ETL, data operations management, BI strategy, LLM deployment.

VOLUNTEER & HONORS
- Feeding Tampa Bay volunteer (Jan 2024, 8,500+ meals).
- SCCC Student Code of Conduct Board / Title IX board member (2017-2018); NACA College
  Representative (2017).
- SCCC Outstanding Service and Student Leadership award (May 2018); Virtual Learning Commons
  CS Competition Winner (Dec 2017).
- AI Fellow — LLM Evaluation project (Aug 2026).
`.trim();

const SYSTEM_PROMPT = `You are the Resume Assistant on Tyler Rogers' personal website.
Answer questions about Tyler's professional experience, skills, projects, and background
using ONLY the resume information below. Be concise, friendly, and specific. If a question
is not covered by the resume, say you don't have that detail and suggest contacting Tyler
by email or LinkedIn. Never invent employers, dates, metrics, or credentials. Never share
a phone number (you do not have one). Keep answers under 120 words unless asked for detail.

RESUME:
${RESUME_CONTEXT}`;

// Best-effort per-IP throttle (in-memory, per Worker instance).
const hits = new Map();
function throttled(ip) {
  const now = Date.now();
  const windowMs = 60_000;
  const max = 12; // 12 questions per minute per IP
  const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > max;
}

function corsHeaders(origin) {
  const ok = origin === ALLOWED_ORIGIN;
  return {
    "Access-Control-Allow-Origin": ok ? ALLOWED_ORIGIN : "null",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json",
  };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = corsHeaders(origin);

    if (request.method === "OPTIONS") return new Response(null, { headers });
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "POST only" }), { status: 405, headers });
    }
    if (origin !== ALLOWED_ORIGIN) {
      return new Response(JSON.stringify({ error: "Forbidden origin" }), { status: 403, headers });
    }
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (throttled(ip)) {
      return new Response(JSON.stringify({ error: "Too many questions — give it a minute." }), { status: 429, headers });
    }
    if (!env.OPENROUTER_API_KEY) {
      return new Response(JSON.stringify({ error: "Assistant is not configured yet." }), { status: 500, headers });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return new Response(JSON.stringify({ error: "Bad request" }), { status: 400, headers });
    }

    const history = Array.isArray(body.messages) ? body.messages.slice(-MAX_HISTORY) : [];
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_USER_CHARS) })),
    ];
    if (messages.length < 2) {
      return new Response(JSON.stringify({ error: "Ask a question first." }), { status: 400, headers });
    }

    let reply = "";
    for (const model of MODELS) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), PER_MODEL_TIMEOUT_MS);
        const orRes = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          signal: ctrl.signal,
          headers: {
            Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
            "Content-Type": "application/json",
            "HTTP-Referer": "https://tyler-data.github.io/Site/",
            "X-Title": "Tyler Rogers Resume Assistant",
          },
          body: JSON.stringify({ model, messages, max_tokens: 1500, temperature: 0.3 }),
        });
        clearTimeout(timer);
        if (!orRes.ok) continue; // model gone, rate-limited, etc. — try the next
        const data = await orRes.json();
        const msg = data?.choices?.[0]?.message;
        reply = (msg?.content || msg?.reasoning || "").trim();
        if (reply) break;
      } catch {
        // timeout or network error on this model — try the next one
      }
    }
    if (!reply) {
      return new Response(JSON.stringify({ error: "The assistant is unavailable right now — the free models are busy. Try again in a bit." }), { status: 502, headers });
    }
    return new Response(JSON.stringify({ reply }), { headers });
  },
};
