import { fetchWithTimeout } from '../security/authGuard.js';
import {
  extractOpenAiMessageText,
  resolveGeminiModel,
  resolveOpenAiChatCompletionsUrl,
  resolveOpenAiModel,
  resolveOpenAiReasoningEffort
} from './aiAssistant.js';
import type {
  AiReplyAgentConfig,
  EdgeEnv,
  InboxThread,
  KnowledgeBaseEntry
} from '../types.js';

export const DEFAULT_HANDOFF_KEYWORDS = [
  'refund',
  'complaint',
  'komplain',
  'cancel order',
  'batal',
  'manager',
  'human',
  'agent',
  'admin',
  'cs',
  'legal',
  'scam',
  'penipuan',
  'rusak',
  'damaged'
];

export function defaultAiReplyConfig(): AiReplyAgentConfig {
  return {
    enabled: true,
    tone: 'Helpful, concise, and professional',
    language: 'auto',
    fallbackToHumanOnLowConfidence: true,
    handoffKeywords: [...DEFAULT_HANDOFF_KEYWORDS],
    systemNotes: 'Answer strictly using the provided knowledge base. Never invent prices, promo codes, or policies.',
    signature: ''
  };
}

export function sanitizeAiReplyConfig(raw: unknown, current?: AiReplyAgentConfig): AiReplyAgentConfig {
  const base = current ?? defaultAiReplyConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const obj = raw as Record<string, unknown>;
  const handoffKeywords = Array.isArray(obj.handoffKeywords)
    ? obj.handoffKeywords
        .map((k) => String(k ?? '').trim().toLowerCase().slice(0, 60))
        .filter(Boolean)
        .slice(0, 50)
    : base.handoffKeywords;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : base.enabled,
    tone: typeof obj.tone === 'string' && obj.tone.trim() ? obj.tone.trim().slice(0, 160) : base.tone,
    language:
      typeof obj.language === 'string' && obj.language.trim()
        ? obj.language.trim().slice(0, 20)
        : base.language,
    fallbackToHumanOnLowConfidence:
      typeof obj.fallbackToHumanOnLowConfidence === 'boolean'
        ? obj.fallbackToHumanOnLowConfidence
        : base.fallbackToHumanOnLowConfidence,
    handoffKeywords,
    systemNotes:
      typeof obj.systemNotes === 'string' ? obj.systemNotes.trim().slice(0, 1200) : base.systemNotes,
    signature:
      typeof obj.signature === 'string' ? obj.signature.trim().slice(0, 120) : base.signature
  };
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was', 'were',
  'you', 'your', 'can', 'could', 'would', 'will', 'how', 'what', 'when', 'where', 'why',
  'yang', 'dan', 'atau', 'dari', 'untuk', 'dengan', 'ini', 'itu', 'ada', 'apa', 'bisa',
  'mau', 'kak', 'min', 'halo', 'hai', 'hello', 'hi', 'dong', 'nih', 'ya', 'yah', 'sih',
  'nya', 'di', 'ke', 'se', 'tidak', 'nggak', 'gak', 'kalo', 'kalau', 'apakah'
]);

function tokenize(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ')
    .split(/\s+/)
    .filter((tok) => tok.length >= 2 && !STOPWORDS.has(tok));
}

export interface KnowledgeCitation {
  id: string;
  title: string;
  category: string;
  score: number;
  excerpt: string;
}

export function retrieveKnowledgeSnippets(
  entries: KnowledgeBaseEntry[],
  query: string,
  topK = 4
): KnowledgeCitation[] {
  const enabled = entries.filter((e) => e.enabled && e.content.trim().length > 0);
  if (enabled.length === 0) return [];

  const qTokens = Array.from(new Set(tokenize(query)));
  if (qTokens.length === 0) return [];

  const scored: KnowledgeCitation[] = [];
  for (const entry of enabled) {
    const titleLower = entry.title.toLowerCase();
    const tagsLower = entry.tags.map((t) => t.toLowerCase()).join(' ');
    const contentLower = entry.content.toLowerCase();

    let score = 0;
    let firstHitIdx = -1;
    for (const tok of qTokens) {
      if (titleLower.includes(tok)) score += 3.0;
      if (tagsLower.includes(tok)) score += 2.5;
      const idx = contentLower.indexOf(tok);
      if (idx >= 0) {
        score += 1.2;
        if (firstHitIdx < 0 || idx < firstHitIdx) firstHitIdx = idx;
        // Count up to 3 additional occurrences with diminishing weight
        let pos = idx + tok.length;
        let extra = 0;
        while (extra < 3) {
          const next = contentLower.indexOf(tok, pos);
          if (next < 0) break;
          score += 0.35;
          pos = next + tok.length;
          extra += 1;
        }
      }
    }

    if (score <= 0) continue;
    const normalizedScore = Math.round((score / Math.max(1, qTokens.length)) * 100) / 100;
    const excerptStart = firstHitIdx >= 0 ? Math.max(0, firstHitIdx - 60) : 0;
    const rawSlice = entry.content.slice(excerptStart, excerptStart + 380).trim();
    const excerpt =
      (excerptStart > 0 ? '...' : '') +
      rawSlice +
      (excerptStart + 380 < entry.content.length ? '...' : '');
    scored.push({
      id: entry.id,
      title: entry.title,
      category: entry.category,
      score: normalizedScore,
      excerpt
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, topK));
}

export function detectHumanHandoff(
  latestCustomerText: string,
  config: AiReplyAgentConfig,
  citations: KnowledgeCitation[],
  hasEnabledKnowledge: boolean
): { suggestHandoff: boolean; reason: string | null } {
  const lower = String(latestCustomerText || '').toLowerCase();
  for (const kw of config.handoffKeywords) {
    const clean = kw.trim().toLowerCase();
    if (!clean) continue;
    if (lower.includes(clean)) {
      return {
        suggestHandoff: true,
        reason: `Customer message matched human-handoff keyword "${clean}".`
      };
    }
  }
  if (config.fallbackToHumanOnLowConfidence && hasEnabledKnowledge && citations.length === 0) {
    return {
      suggestHandoff: true,
      reason: 'No matching FAQ/catalog entry found in brand Knowledge Base.'
    };
  }
  return { suggestHandoff: false, reason: null };
}

/**
 * Lightweight edge-safe text extractor for plain UTF-8 text or uncompressed PDF text streams.
 * Compressed FlateDecode/scanned PDFs cannot be decoded without a full PDF binary library;
 * returns extracted empty string so callers can prompt the operator to paste text honestly.
 */
export function extractReadablePdfText(bytes: Uint8Array): { text: string; note?: string } {
  const latin1 = Array.from(bytes.subarray(0, Math.min(bytes.byteLength, 512 * 1024)), (b) =>
    String.fromCharCode(b)
  ).join('');
  if (!latin1.startsWith('%PDF-')) {
    return { text: new TextDecoder('utf-8', { fatal: false }).decode(bytes).trim().slice(0, 16_000) };
  }
  const chunks: string[] = [];
  // Scan each byte once. A malformed literal must never restart the scan at each escape.
  let start = -1;
  let depth = 0;
  for (let i = 0; i < latin1.length; i += 1) {
    const char = latin1[i];
    if (depth === 0) {
      if (char === '%') {
        // PDF comments run from '%' outside string literals until the next CR or LF.
        while (i + 1 < latin1.length && latin1[i + 1] !== '\n' && latin1[i + 1] !== '\r') {
          i += 1;
        }
        continue;
      }
      if (char === '(') {
        start = i + 1;
        depth = 1;
      }
      continue;
    }
    if (char === '\\') {
      i += 1;
      continue;
    }
    if (char === '(') {
      depth += 1;
      continue;
    }
    if (char !== ')') continue;
    depth -= 1;
    if (depth !== 0) continue;
    let operator = i + 1;
    while (operator < latin1.length && /\s/.test(latin1[operator])) operator += 1;
    if (!latin1.startsWith('Tj', operator) && latin1[operator] !== "'" && latin1[operator] !== '"') continue;
    const unescaped = latin1.slice(start, i)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, ' ')
      .replace(/\\t/g, ' ')
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')')
      .replace(/\\\\/g, '\\')
      .trim();
    if (unescaped.length >= 2 && /[A-Za-z0-9]/.test(unescaped)) {
      chunks.push(unescaped);
    }
    if (chunks.length >= 2000) break;
  }
  const joined = chunks.join(' ').replace(/\s{2,}/g, ' ').trim().slice(0, 16_000);
  if (!joined) {
    return {
      text: '',
      note: 'This PDF uses compressed streams or scanned images. Paste the key FAQ/catalog text directly so the AI Reply Agent can cite it accurately.'
    };
  }
  return { text: joined };
}

export interface KnowledgeDraftResult {
  draftText: string;
  citations: KnowledgeCitation[];
  confidence: 'high' | 'medium' | 'low';
  suggestHandoff: boolean;
  handoffReason: string | null;
  provider: 'workers-ai' | 'gemini' | 'openai' | 'knowledge-fallback';
}

export async function draftKnowledgeBackedReply(
  env: EdgeEnv | undefined,
  params: {
    brandName: string;
    thread: InboxThread;
    knowledge: KnowledgeBaseEntry[];
    config: AiReplyAgentConfig;
    customInstruction?: string;
  }
): Promise<KnowledgeDraftResult> {
  const contactMsgs = params.thread.messages.filter((m) => m.sender === 'contact');
  const latestCustomer =
    contactMsgs[contactMsgs.length - 1]?.text ||
    params.thread.messages[params.thread.messages.length - 1]?.text ||
    '';

  const recentQuery = contactMsgs
    .slice(-2)
    .map((m) => m.text)
    .join(' ');
  const enabledEntries = params.knowledge.filter((k) => k.enabled && k.content.trim().length > 0);
  const citations = retrieveKnowledgeSnippets(enabledEntries, recentQuery || latestCustomer, 4);
  const topScore = citations[0]?.score ?? 0;
  const confidence: 'high' | 'medium' | 'low' =
    topScore >= 2.0 ? 'high' : topScore >= 0.8 ? 'medium' : 'low';

  const handoff = detectHumanHandoff(
    latestCustomer,
    params.config,
    citations,
    enabledEntries.length > 0
  );

  const kbContext =
    citations.length > 0
      ? citations
          .map((c, idx) => `[KB-${idx + 1}: ${c.title} (${c.category})]\n${c.excerpt}`)
          .join('\n\n')
      : 'No matching knowledge base documents were retrieved.';

  const historyText = params.thread.messages
    .slice(-8)
    .map((m) => `${m.sender === 'contact' ? 'Customer' : 'Brand'}: ${m.text}`)
    .join('\n');

  const langRule =
    params.config.language && params.config.language !== 'auto'
      ? `Reply strictly in language "${params.config.language}".`
      : 'Reply in the same language the customer used.';

  const systemPrompt = [
    `You are the customer support reply drafter for "${params.brandName}" (${params.thread.network} ${params.thread.channelType}).`,
    `Tone: ${params.config.tone}.`,
    langRule,
    params.config.systemNotes,
    'If the Knowledge Base does not contain a required fact (price, stock, refund exception), politely say a human team member will confirm shortly. Never invent facts.',
    'Do not use em dashes. Return only the ready-to-send reply text without quotes or markdown headings.'
  ]
    .filter(Boolean)
    .join(' ');

  const userPrompt = [
    `Knowledge Base Excerpts:\n${kbContext}`,
    `Conversation History:\n${historyText}`,
    params.customInstruction?.trim()
      ? `Operator Guidance: ${params.customInstruction.trim()}`
      : ''
  ]
    .filter(Boolean)
    .join('\n\n');

  const finalizeText = (raw: string): string => {
    const cleaned = raw.replace(/\u2014/g, ',').trim();
    if (params.config.signature && !cleaned.endsWith(params.config.signature)) {
      return `${cleaned}\n${params.config.signature}`;
    }
    return cleaned;
  };

  // 1. Cloudflare Workers AI
  if (env?.AI) {
    try {
      const out = (await env.AI.run('@cf/meta/llama-3.1-8b-instruct', {
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        max_tokens: 300
      })) as { response?: string };
      if (out?.response?.trim()) {
        return {
          draftText: finalizeText(out.response),
          citations,
          confidence,
          suggestHandoff: handoff.suggestHandoff,
          handoffReason: handoff.reason,
          provider: 'workers-ai'
        };
      }
    } catch {
      // Fall through cleanly
    }
  }

  // 2. Gemini API
  if (env?.GEMINI_API_KEY) {
    try {
      const geminiModel = resolveGeminiModel(env.GEMINI_MODEL);
      const res = await fetchWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': env.GEMINI_API_KEY
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }]
          })
        }
      );
      const j = (await res.json().catch(() => ({}))) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const text = j.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (res.ok && text) {
        return {
          draftText: finalizeText(text),
          citations,
          confidence,
          suggestHandoff: handoff.suggestHandoff,
          handoffReason: handoff.reason,
          provider: 'gemini'
        };
      }
      if (!res.ok) {
        console.warn('[ai-reply] Gemini reply draft returned HTTP', res.status);
      }
    } catch (err) {
      console.warn('[ai-reply] Gemini reply draft failed:', err instanceof Error ? err.message : 'unknown error');
    }
  }

  // 3. OpenAI-compatible API (OpenAI, SumoPod, etc.)
  if (env?.OPENAI_API_KEY) {
    try {
      const endpoint = resolveOpenAiChatCompletionsUrl(env.OPENAI_BASE_URL);
      const model = resolveOpenAiModel(env.OPENAI_MODEL);
      const reasoningEffort = resolveOpenAiReasoningEffort(env.OPENAI_REASONING_EFFORT);
      const requestBody: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        max_tokens: 1024
      };
      if (reasoningEffort) {
        requestBody.reasoning_effort = reasoningEffort;
      }
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody)
      }, 20000);
      const j = await res.json().catch(() => ({}));
      const text = extractOpenAiMessageText(j);
      if (res.ok && text) {
        return {
          draftText: finalizeText(text),
          citations,
          confidence,
          suggestHandoff: handoff.suggestHandoff,
          handoffReason: handoff.reason,
          provider: 'openai'
        };
      }
    } catch {
      // Fall through cleanly
    }
  }

  // 4. Deterministic Knowledge-Grounded Fallback (never invents facts)
  const greeting = `Hi ${params.thread.contactName || 'there'}, thanks for reaching out to ${params.brandName}!`;
  let body: string;
  if (handoff.suggestHandoff && citations.length === 0) {
    body =
      'I want to make sure you get accurate help on this, so I am flagging your conversation for a human team member to reply directly shortly.';
  } else if (citations.length > 0) {
    const primary = citations[0];
    body = `Based on our ${primary.title} (${primary.category}): ${primary.excerpt}`;
    if (handoff.suggestHandoff) {
      body += ' I have also flagged this conversation so a human team member can assist you directly.';
    } else {
      body += ' Let us know if you need any further details!';
    }
  } else {
    body =
      'Our team received your message and will follow up with exact details shortly. (Tip: add FAQ or catalog documents in the Knowledge Base to generate grounded answers.)';
  }

  return {
    draftText: finalizeText(`${greeting} ${body}`),
    citations,
    confidence,
    suggestHandoff: handoff.suggestHandoff,
    handoffReason: handoff.reason,
    provider: 'knowledge-fallback'
  };
}
