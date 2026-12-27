const { scrubPii, containsPotentialPii } = require('../utils/piiScrubber');

const GEMINI_DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

function countWords(text) {
  if (!text) return 0;
  return String(text).trim().split(/\s+/).filter(Boolean).length;
}

function enforceWordLimit(text, maxWords = 250) {
  const cleaned = scrubPii(text || '');
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) {
    return cleaned;
  }
  return `${words.slice(0, maxWords - 1).join(' ')}…`;
}

function getIsoWeekLabel(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function clampScore(val, fallback = 3) {
  const num = Math.round(Number(val));
  if (Number.isNaN(num)) return fallback;
  return Math.min(5, Math.max(1, num));
}

function computePriority(severity, frequencyCount, userImpact, businessImpact, totalReviews) {
  const share = totalReviews > 0 ? frequencyCount / totalReviews : 0;
  let freqScore = 1;
  if (share >= 0.25 || frequencyCount >= 15) freqScore = 5;
  else if (share >= 0.15 || frequencyCount >= 8) freqScore = 4;
  else if (share >= 0.08 || frequencyCount >= 4) freqScore = 3;
  else if (share >= 0.03 || frequencyCount >= 2) freqScore = 2;

  const composite = Number(
    (severity * 0.35 + freqScore * 0.25 + userImpact * 0.2 + businessImpact * 0.2).toFixed(2)
  );

  let priority = 'P2';
  if (composite >= 4.0 || (severity === 5 && frequencyCount >= 2)) {
    priority = 'P0';
  } else if (composite >= 2.8 || severity >= 4) {
    priority = 'P1';
  }

  return { composite, priority };
}

/**
 * Builds a strict, token-efficient Gemini prompt for any user app.
 * Shared between our Node.js service and the n8n workflow.
 */
function buildGeminiRequestBody({ appName, reviews, previousRunSummary = null }) {
  // Compact payload: only non-PII fields, cap review body length to keep free-tier tokens low
  const compactReviews = reviews.slice(0, 150).map((r) => ({
    id: r.id,
    store: r.store,
    rating: r.rating,
    date: String(r.review_date).slice(0, 10),
    text: String(r.body_clean || '').slice(0, 320),
  }));

  const systemInstruction = [
    'You are a Senior Product Insights Analyst.',
    'Analyze ONLY the anonymized app reviews provided. NEVER invent facts or include any personally identifiable information (PII).',
    'STRICT CONSTRAINTS:',
    '1. Classify reviews into a MAXIMUM of 5 concise themes (3 to 5 themes total). Every review id MUST be assigned to exactly one of those themes and one sentiment ("Positive", "Neutral", or "Negative").',
    '2. Identify recurring product issues and rate each on severity_score (1-5), frequency_count (integer >=1), user_impact_score (1-5), business_impact_score (1-5), and priority ("P0" Critical, "P1" High, "P2" Medium/Low).',
    '3. Generate a one-page Weekly Product Pulse strictly UNDER 220 words (hard ceiling 250 words) containing:',
    '   - top_themes: exactly top 3 themes with concise insight',
    '   - user_quotes: exactly 3 genuine, short anonymized quotes taken verbatim from the provided review texts (no names/PII)',
    '   - recommendations: exactly 3 specific, actionable product recommendations tied to top issues',
    '4. Return ONLY valid JSON matching the exact requested schema — no markdown fences, no commentary.',
  ].join('\n');

  const userPrompt = JSON.stringify({
    app_name: appName,
    previous_run_context: previousRunSummary,
    total_reviews_in_batch: compactReviews.length,
    reviews: compactReviews,
    required_output_schema: {
      themes: [
        { theme_name: 'string (max 5 total)', description: 'string' },
      ],
      classifications: [
        { review_id: 'number (must match input id)', theme_name: 'string (must match themes)', sentiment: 'Positive | Neutral | Negative' },
      ],
      issues: [
        {
          theme_name: 'string',
          issue_title: 'string',
          summary: 'string',
          priority: 'P0 | P1 | P2',
          severity_score: '1-5',
          frequency_count: 'integer',
          user_impact_score: '1-5',
          business_impact_score: '1-5',
          sample_quote_clean: 'short genuine anonymized quote from input reviews',
          recommended_action: 'concrete next step',
        },
      ],
      weekly_pulse: {
        headline: 'short 1-line summary',
        top_themes: [{ theme_name: 'string', insight: 'short 1-sentence insight' }],
        user_quotes: [{ quote: 'verbatim anonymized quote', theme_name: 'string', rating: '1-5' }],
        recommendations: [{ priority: 'P0 | P1 | P2', action: 'concrete actionable recommendation' }],
        pulse_markdown: 'Clean executive summary (strictly <= 220 words) combining top 3 themes, 3 anonymized quotes, and 3 actionable recommendations.',
      },
    },
  });

  return {
    system_instruction: {
      parts: [{ text: systemInstruction }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text: userPrompt }],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        required: ['themes', 'classifications', 'issues', 'weekly_pulse'],
        properties: {
          themes: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['theme_name', 'description'],
              properties: {
                theme_name: { type: 'STRING' },
                description: { type: 'STRING' },
              },
            },
          },
          classifications: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['review_id', 'theme_name', 'sentiment'],
              properties: {
                review_id: { type: 'INTEGER' },
                theme_name: { type: 'STRING' },
                sentiment: { type: 'STRING', enum: ['Positive', 'Neutral', 'Negative'] },
              },
            },
          },
          issues: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: [
                'theme_name',
                'issue_title',
                'summary',
                'priority',
                'severity_score',
                'frequency_count',
                'user_impact_score',
                'business_impact_score',
                'sample_quote_clean',
                'recommended_action',
              ],
              properties: {
                theme_name: { type: 'STRING' },
                issue_title: { type: 'STRING' },
                summary: { type: 'STRING' },
                priority: { type: 'STRING', enum: ['P0', 'P1', 'P2'] },
                severity_score: { type: 'INTEGER' },
                frequency_count: { type: 'INTEGER' },
                user_impact_score: { type: 'INTEGER' },
                business_impact_score: { type: 'INTEGER' },
                sample_quote_clean: { type: 'STRING' },
                recommended_action: { type: 'STRING' },
              },
            },
          },
          weekly_pulse: {
            type: 'OBJECT',
            required: ['headline', 'top_themes', 'user_quotes', 'recommendations', 'pulse_markdown'],
            properties: {
              headline: { type: 'STRING' },
              top_themes: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  required: ['theme_name', 'insight'],
                  properties: {
                    theme_name: { type: 'STRING' },
                    insight: { type: 'STRING' },
                  },
                },
              },
              user_quotes: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  required: ['quote', 'theme_name', 'rating'],
                  properties: {
                    quote: { type: 'STRING' },
                    theme_name: { type: 'STRING' },
                    rating: { type: 'INTEGER' },
                  },
                },
              },
              recommendations: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  required: ['priority', 'action'],
                  properties: {
                    priority: { type: 'STRING', enum: ['P0', 'P1', 'P2'] },
                    action: { type: 'STRING' },
                  },
                },
              },
              pulse_markdown: { type: 'STRING' },
            },
          },
        },
      },
    },
  };
}

function safeParseJson(rawText) {
  const stripped = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    // Strip trailing commas before } or ] as a fallback
    const repaired = stripped.replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(repaired);
  }
}

/**
 * Calls Google Gemini Free Tier REST API using GEMINI_API_KEY.
 */
async function callGeminiApi(requestBody, apiKey = process.env.GEMINI_API_KEY, model = GEMINI_DEFAULT_MODEL) {
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured in .env. Add your free key from Google AI Studio or run via n8n.');
    err.statusCode = 400;
    throw err;
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const maxAttempts = 3;

  let response;
  let lastErrorText = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(requestBody),
    });

    if (response.ok) {
      break;
    }

    lastErrorText = await response.text();
    const retryable = response.status === 429 || response.status === 503 || response.status === 500;
    if (!retryable || attempt === maxAttempts) {
      const err = new Error(`Gemini API returned HTTP ${response.status}: ${lastErrorText.slice(0, 300)}`);
      err.statusCode = 502;
      throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    const err = new Error('Gemini API returned an empty response payload.');
    err.statusCode = 502;
    throw err;
  }

  return safeParseJson(rawText);
}

/**
 * Enforces all strict product guardrails in deterministic code:
 * - Maximum 5 themes
 * - Every review gets a valid theme + sentiment
 * - Exact KPI math computed from actual reviews (never LLM guesswork)
 * - Transparent P0/P1/P2 prioritization scoring
 * - Weekly Product Pulse strictly <= 250 words with 3 themes, 3 anonymized quotes, 3 actions
 * - Zero PII across all outputs
 */
function validateAndNormalizeAnalysis(aiOutput, reviews) {
  if (!aiOutput || typeof aiOutput !== 'object') {
    throw new Error('AI output must be a valid JSON object.');
  }

  // 1. Enforce max 5 themes
  const rawThemes = Array.isArray(aiOutput.themes) ? aiOutput.themes : [];
  const themeMap = new Map();
  for (const t of rawThemes) {
    const name = scrubPii(t?.theme_name || '').slice(0, 80);
    if (!name || themeMap.has(name.toLowerCase())) continue;
    if (themeMap.size < 5) {
      themeMap.set(name.toLowerCase(), {
        theme_name: name,
        description: scrubPii(t?.description || ''),
      });
    }
  }
  if (themeMap.size === 0) {
    themeMap.set('general feedback', {
      theme_name: 'General Feedback',
      description: 'General user feedback and app experience.',
    });
  }

  const canonicalThemes = Array.from(themeMap.values());
  const fallbackThemeName = canonicalThemes[canonicalThemes.length - 1].theme_name;

  function resolveThemeName(candidate) {
    if (!candidate) return fallbackThemeName;
    const key = String(candidate).trim().toLowerCase();
    if (themeMap.has(key)) return themeMap.get(key).theme_name;
    // Partial match fallback
    for (const t of canonicalThemes) {
      if (t.theme_name.toLowerCase().includes(key) || key.includes(t.theme_name.toLowerCase())) {
        return t.theme_name;
      }
    }
    return fallbackThemeName;
  }

  // 2. Map classifications to real review IDs + fallback heuristic if LLM missed any ID
  const validSentiments = new Set(['Positive', 'Neutral', 'Negative']);
  const rawClassMap = new Map();
  for (const c of Array.isArray(aiOutput.classifications) ? aiOutput.classifications : []) {
    const rid = Number(c?.review_id);
    if (!Number.isInteger(rid)) continue;
    const sentiment = validSentiments.has(c.sentiment) ? c.sentiment : null;
    rawClassMap.set(rid, {
      theme_name: resolveThemeName(c.theme_name),
      sentiment,
    });
  }

  const normalizedClassifications = [];
  const themeBuckets = new Map(
    canonicalThemes.map((t) => [
      t.theme_name,
      { ...t, review_count: 0, ratingSum: 0, positive_count: 0, neutral_count: 0, negative_count: 0 },
    ])
  );

  let ratingSum = 0;
  let posTotal = 0;
  let neuTotal = 0;
  let negTotal = 0;

  for (const r of reviews) {
    const match = rawClassMap.get(r.id);
    const themeName = match ? match.theme_name : fallbackThemeName;
    let sentiment = match?.sentiment;
    if (!sentiment) {
      sentiment = r.rating >= 4 ? 'Positive' : r.rating === 3 ? 'Neutral' : 'Negative';
    }

    normalizedClassifications.push({
      review_id: r.id,
      theme_name: themeName,
      sentiment,
    });

    ratingSum += r.rating;
    if (sentiment === 'Positive') posTotal++;
    else if (sentiment === 'Neutral') neuTotal++;
    else negTotal++;

    const bucket = themeBuckets.get(themeName);
    bucket.review_count++;
    bucket.ratingSum += r.rating;
    if (sentiment === 'Positive') bucket.positive_count++;
    else if (sentiment === 'Neutral') bucket.neutral_count++;
    else bucket.negative_count++;
  }

  const totalAnalyzed = reviews.length;
  const avgRating = totalAnalyzed > 0 ? Number((ratingSum / totalAnalyzed).toFixed(2)) : 0;
  const positivePct = totalAnalyzed > 0 ? Number(((posTotal / totalAnalyzed) * 100).toFixed(1)) : 0;
  const neutralPct = totalAnalyzed > 0 ? Number(((neuTotal / totalAnalyzed) * 100).toFixed(1)) : 0;
  const negativePct = totalAnalyzed > 0 ? Number(((negTotal / totalAnalyzed) * 100).toFixed(1)) : 0;

  const themeStats = Array.from(themeBuckets.values())
    .map((b) => ({
      theme_name: b.theme_name,
      description: b.description,
      review_count: b.review_count,
      share_pct: totalAnalyzed > 0 ? Number(((b.review_count / totalAnalyzed) * 100).toFixed(1)) : 0,
      avg_rating: b.review_count > 0 ? Number((b.ratingSum / b.review_count).toFixed(2)) : 0,
      positive_count: b.positive_count,
      neutral_count: b.neutral_count,
      negative_count: b.negative_count,
    }))
    .sort((a, b) => b.review_count - a.review_count)
    .slice(0, 5);

  // 3. Normalize & prioritize recurring issues (P0 / P1 / P2)
  const rawIssues = Array.isArray(aiOutput.issues) ? aiOutput.issues : [];
  const normalizedIssues = rawIssues
    .map((item) => {
      const severity = clampScore(item?.severity_score, 3);
      const userImpact = clampScore(item?.user_impact_score, 3);
      const businessImpact = clampScore(item?.business_impact_score, 3);
      const frequency = Math.max(1, Number.parseInt(item?.frequency_count, 10) || 1);
      const { composite, priority } = computePriority(
        severity,
        frequency,
        userImpact,
        businessImpact,
        totalAnalyzed
      );

      return {
        theme_name: resolveThemeName(item?.theme_name),
        issue_title: scrubPii(item?.issue_title || 'Recurring User Issue').slice(0, 120),
        summary: scrubPii(item?.summary || '').slice(0, 400),
        priority,
        severity_score: severity,
        frequency_count: frequency,
        user_impact_score: userImpact,
        business_impact_score: businessImpact,
        composite_score: composite,
        sample_quote_clean: scrubPii(item?.sample_quote_clean || '').slice(0, 260),
        recommended_action: scrubPii(item?.recommended_action || '').slice(0, 300),
      };
    })
    .sort((a, b) => {
      const rank = { P0: 0, P1: 1, P2: 2 };
      if (rank[a.priority] !== rank[b.priority]) return rank[a.priority] - rank[b.priority];
      return b.composite_score - a.composite_score;
    });

  // 4. Normalize Weekly Product Pulse (strictly <= 250 words, top 3 themes, 3 anonymized quotes, 3 actions)
  const rawPulse = aiOutput.weekly_pulse || {};
  const top3Themes = (Array.isArray(rawPulse.top_themes) && rawPulse.top_themes.length > 0
    ? rawPulse.top_themes.slice(0, 3)
    : themeStats.slice(0, 3)
  ).map((t) => ({
    theme_name: resolveThemeName(t.theme_name),
    insight: scrubPii(t.insight || t.description || '').slice(0, 160),
  }));

  const rawQuotes = Array.isArray(rawPulse.user_quotes) ? rawPulse.user_quotes.slice(0, 3) : [];
  const top3Quotes = rawQuotes.map((q) => ({
    quote: scrubPii(typeof q === 'string' ? q : q?.quote || '').slice(0, 180),
    theme_name: resolveThemeName(q?.theme_name),
    rating: clampScore(q?.rating, 3),
  }));
  // Backfill from actual anonymized reviews if fewer than 3 quotes returned
  for (let i = 0; top3Quotes.length < 3 && i < reviews.length; i++) {
    const r = reviews[i];
    const qText = scrubPii(r.body_clean).slice(0, 160);
    if (qText && !top3Quotes.some((existing) => existing.quote === qText)) {
      top3Quotes.push({
        quote: qText,
        theme_name: fallbackThemeName,
        rating: r.rating,
      });
    }
  }

  const top3Actions = (Array.isArray(rawPulse.recommendations) && rawPulse.recommendations.length > 0
    ? rawPulse.recommendations.slice(0, 3)
    : normalizedIssues.slice(0, 3).map((iss) => ({ priority: iss.priority, action: iss.recommended_action }))
  ).map((a) => ({
    priority: ['P0', 'P1', 'P2'].includes(a?.priority) ? a.priority : 'P1',
    action: scrubPii(typeof a === 'string' ? a : a?.action || '').slice(0, 180),
  }));

  let pulseText = scrubPii(rawPulse.pulse_markdown || '');
  if (!pulseText) {
    const lines = [
      scrubPii(rawPulse.headline || 'Weekly Product Pulse'),
      '',
      'Top 3 Themes:',
      ...top3Themes.map((t, i) => `${i + 1}. ${t.theme_name}: ${t.insight}`),
      '',
      'User Voices (Anonymized):',
      ...top3Quotes.map((q) => `- "${q.quote}" (${q.rating}/5)`),
      '',
      'Recommended Actions:',
      ...top3Actions.map((a, i) => `${i + 1}. [${a.priority}] ${a.action}`),
    ];
    pulseText = lines.join('\n');
  }
  pulseText = enforceWordLimit(pulseText, 250);

  // Final PII sanity assertion
  if (containsPotentialPii(pulseText)) {
    pulseText = scrubPii(pulseText);
  }

  const pulseJson = {
    headline: scrubPii(rawPulse.headline || 'Weekly Product Pulse').slice(0, 140),
    word_count: countWords(pulseText),
    top_themes: top3Themes,
    user_quotes: top3Quotes,
    recommendations: top3Actions,
  };

  return {
    metrics: {
      total_reviews_analyzed: totalAnalyzed,
      avg_rating: avgRating,
      positive_pct: positivePct,
      neutral_pct: neutralPct,
      negative_pct: negativePct,
    },
    themes: themeStats,
    issues: normalizedIssues,
    classifications: normalizedClassifications,
    pulse_text: pulseText,
    pulse_json: pulseJson,
  };
}

module.exports = {
  buildGeminiRequestBody,
  callGeminiApi,
  validateAndNormalizeAnalysis,
  countWords,
  enforceWordLimit,
  getIsoWeekLabel,
  computePriority,
};
