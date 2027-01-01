import { createClient } from 'npm:@supabase/supabase-js@^2.119.2';
import { GoogleGenAI, ThinkingLevel, Type } from 'npm:@google/genai@^3.6.1';

type AssistMode =
  | 'markdown'
  | 'canvas_diagram'
  | 'analyze'
  | 'polish_text'
  | 'fix_markdown'
  | 'suggest_title'
  | 'agent_turn';

const ALLOWED_MODES = new Set<AssistMode>([
  'markdown',
  'canvas_diagram',
  'analyze',
  'polish_text',
  'fix_markdown',
  'suggest_title',
  'agent_turn',
]);

const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

interface AssistBody {
  mode?: unknown;
  prompt?: unknown;
  context?: unknown;
  style?: unknown;
  imageBase64?: unknown;
  imageMimeType?: unknown;
}

function getAllowedOrigins(): string[] {
  const raw = Deno.env.get('ALLOWED_ORIGINS') ?? '';
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const KNOWN_HOST_ORIGINS = [
  'https://nagy-board-v9.vercel.app',
  'https://aistudio.google.com',
];

function resolveCorsHeaders(req: Request): { headers: Record<string, string>; originAllowed: boolean } {
  const requestOrigin = req.headers.get('origin') ?? '';
  const allowlist = getAllowedOrigins();

  let allowOriginHeader = '';
  let originAllowed = true;

  if (allowlist.length > 0) {
    const merged = Array.from(new Set([...allowlist, ...KNOWN_HOST_ORIGINS]));
    if (requestOrigin && merged.includes(requestOrigin)) {
      allowOriginHeader = requestOrigin;
    } else if (!requestOrigin) {
      allowOriginHeader = allowlist[0];
    } else {
      originAllowed = false;
    }
  } else if (requestOrigin) {
    allowOriginHeader = requestOrigin;
  }

  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-gemini-api-key',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };

  if (allowOriginHeader) {
    headers['Access-Control-Allow-Origin'] = allowOriginHeader;
  }

  return { headers, originAllowed };
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

function asTrimmedString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function stripOuterMdFence(raw: string): string {
  const md = (raw || '').trim();
  const match = /^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n?```$/i.exec(md);
  return match ? match[1].trim() : md;
}

function parseJsonSafe(raw: string): unknown {
  const txt = (raw || '{}').trim();
  try {
    return JSON.parse(txt);
  } catch {
    const fenced = /^```(?:json)?\r?\n([\s\S]*?)\r?\n?```$/i.exec(txt);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = txt.indexOf('{');
    const end = txt.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(txt.slice(start, end + 1));
    }
    throw new Error('تعذر قراءة صيغة الاستجابة من Gemini.');
  }
}

const PRIMARY_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
const FAST_MODELS = ['gemini-3.5-flash-lite', 'gemini-4-hydrogen', 'gemini-2.5-flash'];

// --- Gemini key rotation ---------------------------------------------------
// Priority: 1) admin shared trial pool, 2) user's own stored keys,
// 3) legacy personal header key, 4) platform GEMINI_API_KEYS/GEMINI_API_KEY
// secrets. Stored keys are AES-256-GCM ciphertext decrypted with
// GEMINI_KEYS_ENCRYPTION_SECRET (same value as Vercel). Quota/403/invalid
// failures cool the key down and rotate to the next key immediately.
interface KeyEntry {
  key: string;
  source: 'admin' | 'user' | 'personal' | 'platform';
  id?: string;
  cooldownUntil?: number;
}

const keyCooldowns = new Map<string, number>();

function parseKeys(raw: string | undefined | null): string[] {
  const out: string[] = [];
  for (const part of String(raw || '').split(/[,\n;]+/)) {
    const clean = part.trim().replace(/^["']|["']$/g, '').trim();
    if (clean && clean !== 'MY_GEMINI_API_KEY' && !out.includes(clean)) out.push(clean);
  }
  return out;
}

function classifyKeyError(err: unknown): 'quota' | 'permission' | 'invalid_key' | 'other' {
  const msg = err instanceof Error ? err.message : String(err || '');
  const status = Number((err as any)?.status ?? (err as any)?.code);
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit|too many requests|\b429\b/i.test(msg)) return 'quota';
  if (/API_KEY_INVALID|API key not valid|invalid api key|API key expired/i.test(msg)) return 'invalid_key';
  if (status === 403 || status === 401 || /PERMISSION_DENIED|permission denied|unauthenticated|\b403\b/i.test(msg)) return 'permission';
  return 'other';
}

async function decryptStoredKey(ciphertext: string, ivB64: string): Promise<string> {
  const secret = (Deno.env.get('GEMINI_KEYS_ENCRYPTION_SECRET') || '').trim();
  if (!secret) throw new Error('GEMINI_KEYS_ENCRYPTION_SECRET_MISSING');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  const cryptoKey = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['decrypt']);
  const fromB64 = (v: string) => Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(ivB64) },
    cryptoKey,
    fromB64(ciphertext)
  );
  return new TextDecoder().decode(plain);
}

async function loadStoredEntries(
  userClient: any,
  rpcName: string,
  source: 'admin' | 'user'
): Promise<KeyEntry[]> {
  try {
    const { data, error } = await userClient.rpc(rpcName);
    if (error || !Array.isArray(data)) return [];
    const entries: KeyEntry[] = [];
    for (const row of data) {
      try {
        const key = await decryptStoredKey(String(row.ciphertext), String(row.iv));
        if (key) {
          entries.push({
            key,
            source,
            id: String(row.id),
            cooldownUntil: row.cooldown_until ? Date.parse(String(row.cooldown_until)) : undefined,
          });
        }
      } catch {
        // Skip undecryptable rows (e.g. encryption secret rotated).
      }
    }
    return entries;
  } catch {
    return [];
  }
}

interface ResolvedEntries {
  entries: KeyEntry[];
  hasOwnKeys: boolean;
}

async function resolveEntries(userClient: any, personalHeaderKey: string): Promise<ResolvedEntries> {
  const [adminEntries, userEntries] = await Promise.all([
    loadStoredEntries(userClient, 'get_admin_gemini_key_ciphertexts', 'admin'),
    loadStoredEntries(userClient, 'get_my_gemini_key_ciphertexts', 'user'),
  ]);
  const personalEntries: KeyEntry[] = parseKeys(personalHeaderKey).map((key) => ({
    key,
    source: 'personal' as const,
  }));
  const platformEntries: KeyEntry[] = [
    ...parseKeys(Deno.env.get('GEMINI_API_KEYS')),
    ...parseKeys(Deno.env.get('GEMINI_API_KEY')),
  ]
    .filter((key, i, arr) => arr.indexOf(key) === i)
    .map((key) => ({ key, source: 'platform' as const }));
  return {
    entries: [...adminEntries, ...userEntries, ...personalEntries, ...platformEntries],
    hasOwnKeys: userEntries.length > 0 || personalEntries.length > 0,
  };
}

function createClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function isModelNotFoundError(msg: string): boolean {
  return /\b404\b|NOT_FOUND|is not found|not supported for generateContent|model.*does not exist/i.test(msg);
}

function isThinkingConfigUnsupportedError(msg: string): boolean {
  return /thinkingLevel|thinkingConfig|thinking_level|thinking_budget|Thinking is not/i.test(msg);
}

async function generateWithFallback(
  ai: GoogleGenAI,
  models: string[],
  buildParams: (model: string, allowThinking: boolean) => { contents: any; config?: Record<string, any> }
) {
  let lastErr: unknown;
  for (const model of models) {
    for (const allowThinking of [true, false]) {
      const built = buildParams(model, allowThinking);
      try {
        return await ai.models.generateContent({
          model,
          contents: built.contents,
          ...(built.config ? { config: built.config } : {}),
        });
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err || '');
        if (allowThinking && built.config?.thinkingConfig && isThinkingConfigUnsupportedError(msg)) {
          continue;
        }
        if (isModelNotFoundError(msg)) {
          break;
        }
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || 'Gemini error'));
}

async function generateWithRotation(
  resolved: ResolvedEntries,
  userClient: any,
  models: string[],
  buildParams: (model: string, allowThinking: boolean) => { contents: any; config?: Record<string, any> }
) {
  const seen = new Set<string>();
  const pool = resolved.entries.filter((e) => {
    if (!e.key || seen.has(e.key)) return false;
    seen.add(e.key);
    return true;
  });
  if (pool.length === 0) throw new Error('GEMINI_API_KEY_MISSING');
  const now = Date.now();
  const cooldownOf = (e: KeyEntry) =>
    Math.max(keyCooldowns.get(e.key) || 0, e.cooldownUntil || 0);
  const ordered = [...pool].sort((a, b) => {
    const aReady = cooldownOf(a) <= now ? 0 : 1;
    const bReady = cooldownOf(b) <= now ? 0 : 1;
    if (aReady !== bReady) return aReady - bReady;
    if (aReady === 1) return cooldownOf(a) - cooldownOf(b);
    return pool.indexOf(a) - pool.indexOf(b);
  });
  let lastErr: unknown;
  for (let i = 0; i < ordered.length; i++) {
    const entry = ordered[i];
    try {
      const result = await generateWithFallback(createClient(entry.key), models, buildParams);
      keyCooldowns.delete(entry.key);
      if (entry.source === 'user' && entry.id) {
        void userClient.rpc('record_my_gemini_key_result', {
          p_id: entry.id, p_success: true, p_error_kind: null, p_cooldown_seconds: 0,
        });
      }
      return result;
    } catch (err) {
      lastErr = err;
      const kind = classifyKeyError(err);
      if (kind === 'other') throw err;
      const cooldownSeconds = kind === 'quota' ? 300 : 1800;
      keyCooldowns.set(entry.key, Date.now() + cooldownSeconds * 1000);
      if (entry.source === 'user' && entry.id) {
        void userClient.rpc('record_my_gemini_key_result', {
          p_id: entry.id, p_success: false, p_error_kind: kind,
          p_cooldown_seconds: cooldownSeconds,
        });
      }
      if (i === ordered.length - 1) throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Gemini error');
}

const TRIAL_EXHAUSTED_MESSAGE =
  'Σ خلصت مفاتيح التجربة المجانية بتاعة المنصة دلوقتي. عشان تكمل استخدام مميزات الذكاء الاصطناعي، دخّل مفاتيح Gemini بتاعتك من «الإعدادات ← مفاتيح سيجما Σ» — تقدر تضيف أكتر من مفتاح وهيتبدلوا تلقائيًا لما واحد يخلص.';

Deno.serve(async (req: Request): Promise<Response> => {
  const { headers: corsHeaders, originAllowed } = resolveCorsHeaders(req);

  if (!originAllowed) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, corsHeaders);
  }

  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 204, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405, corsHeaders);
  }

  let resolvedForError: ResolvedEntries | null = null;
  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

    if (!supabaseUrl || !supabaseAnonKey) {
      return jsonResponse({ error: 'Supabase server environment variables are missing.' }, 500, corsHeaders);
    }

    const authHeader = req.headers.get('authorization') ?? '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) {
      return jsonResponse({ error: 'Missing Authorization Bearer token.' }, 401, corsHeaders);
    }
    const jwt = authHeader.slice(7).trim();
    if (!jwt) {
      return jsonResponse({ error: 'Empty Authorization token.' }, 401, corsHeaders);
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    });

    const { data: authData, error: authError } = await userClient.auth.getUser(jwt);
    if (authError || !authData?.user) {
      return jsonResponse({ error: 'Invalid or expired authentication token.' }, 401, corsHeaders);
    }

    let body: AssistBody;
    try {
      body = (await req.json()) as AssistBody;
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400, corsHeaders);
    }

    const mode =
      typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode as AssistMode)
        ? (body.mode as AssistMode)
        : null;

    if (!mode) {
      return jsonResponse({ error: 'نوع الطلب غير صالح.' }, 400, corsHeaders);
    }

    const prompt = asTrimmedString(body.prompt, 8000);
    const context = asTrimmedString(body.context, 24000);
    const style = asTrimmedString(body.style, 80);

    let imagePart: { inlineData: { mimeType: string; data: string } } | null = null;
    if (typeof body.imageBase64 === 'string' && body.imageBase64.length > 0) {
      const mimeType =
        typeof body.imageMimeType === 'string' && ALLOWED_MIMES.has(body.imageMimeType)
          ? body.imageMimeType
          : 'image/png';
      const cleanB64 = body.imageBase64
        .replace(/^data:image\/[a-z+]+;base64,/i, '')
        .replace(/\s+/g, '');
      if (cleanB64.length > 10_000_000) {
        return jsonResponse({ error: 'حجم الصورة المرفقة كبير جداً.' }, 400, corsHeaders);
      }
      if (!/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
        return jsonResponse({ error: 'صيغة الصورة غير صالحة.' }, 400, corsHeaders);
      }
      imagePart = { inlineData: { mimeType, data: cleanB64 } };
    }

    const userApiKey = (req.headers.get('x-gemini-api-key') ?? '').trim();
    const resolved = await resolveEntries(userClient, userApiKey);
    resolvedForError = resolved;

    if (mode === 'agent_turn') {
      if (!prompt && !context) {
        return jsonResponse({ error: 'لا يوجد سياق للحصة ليتفاعل معه الوكيل.' }, 400, corsHeaders);
      }
      const response = await generateWithRotation(resolved, userClient, FAST_MODELS, (model, allowThinking) => ({
        contents: [
          `تعليمات الشخصية والدور:\n${prompt}`,
          context ? `سياق الحصة الحالي:\n${context}` : '',
          'اختر إجراءً واحدًا فقط مناسبًا الآن. اكتب بالعربية المصرية الطبيعية، قصيرًا وواضحًا. لا تدّعِ أنك إنسان؛ أنت وكيل ذكاء اصطناعي ظاهر للجميع. إن لم يكن التدخل مفيدًا اختر none.',
        ].filter(Boolean).join('\n\n'),
        config: {
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          systemInstruction:
            'You are a live-class AI agent participant in Nagy Space. Decide ONE action: speak, chat, raise_hand, reaction, poll_answer, draw, create_poll, or none. ' +
            'Student agents act like a real student of the given preset; assistant agents help/summarize; teacher agents explain and may draw/create polls. ' +
            'text in Egyptian Arabic max ~60 words. reaction: applause/likes/hearts/understood/confused/question/fire or empty. pollChoice 0-based or -1.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              action: { type: Type.STRING }, text: { type: Type.STRING },
              speak: { type: Type.BOOLEAN }, reaction: { type: Type.STRING },
              pollChoice: { type: Type.NUMBER }, boardText: { type: Type.STRING },
              pollQuestion: { type: Type.STRING },
              pollOptions: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['action','text','speak','reaction','pollChoice','boardText','pollQuestion','pollOptions'],
          },
        },
      }));
      let parsed: unknown = {};
      try { parsed = JSON.parse(response.text ?? '{}'); } catch { parsed = {}; }
      return jsonResponse({ agent: parsed }, 200, corsHeaders);
    }

    if (mode === 'suggest_title') {
      if (!context) {
        return jsonResponse({ error: 'لا يوجد محتوى كافٍ لاقتراح عنوان.' }, 400, corsHeaders);
      }
      const response = await generateWithRotation(resolved, userClient, FAST_MODELS, (model, allowThinking) => ({
        contents: `اقترح عنواناً قصيراً وواضحاً (من 2 إلى 5 كلمات فقط، بدون علامات تنصيص أو ترقيم) للوحة بيضاء تحتوي على:\n${context}`,
        config: {
          ...(allowThinking && model === 'gemini-3.5-flash-lite'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
            : allowThinking && model === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          systemInstruction:
            'You name Arabic and bilingual digital whiteboards concisely. Return ONLY the plain title text, 2 to 5 words, matching the dominant language (Arabic if Arabic is present).',
        },
      }));
      const title = (response.text ?? '').replace(/[\r\n"«»*#]+/g, ' ').trim().slice(0, 60);
      return jsonResponse({ title }, 200, corsHeaders);
    }

    if (mode === 'polish_text') {
      if (!prompt && !context) {
        return jsonResponse({ error: 'أدخل النص المراد تحسينه.' }, 400, corsHeaders);
      }
      const instruction = style || 'improve';
      const response = await generateWithRotation(resolved, userClient, FAST_MODELS, (model, allowThinking) => ({
        contents: `المطلوب (${instruction}):\n${prompt || context}`,
        config: {
          ...(allowThinking && model === 'gemini-3.5-flash-lite'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
            : allowThinking && model === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          systemInstruction:
            'You are an expert Arabic & bilingual editor for whiteboard notes. ' +
            "Improve clarity, spelling, and phrasing concisely while preserving the author's meaning and technical terms. " +
            'Return ONLY the revised text without introductions or explanations.',
        },
      }));
      return jsonResponse({ text: (response.text ?? '').trim() }, 200, corsHeaders);
    }

    if (mode === 'fix_markdown') {
      if (!context) {
        return jsonResponse({ error: 'المحرر فارغ.' }, 400, corsHeaders);
      }
      const taskNote =
        prompt ||
        'أصلح أي أخطاء في صياغة Mermaid أو KaTeX أو Markmap وحسّن تنسيق Markdown دون تغيير المعنى.';
      const response = await generateWithRotation(resolved, userClient, PRIMARY_MODELS, (_model, allowThinking) => ({
        contents: `التعليمات: ${taskNote}\n\nالمحتوى الحالي:\n${context}`,
        config: {
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          systemInstruction:
            'You are a technical Markdown editor for Nagy Space supporting GFM, KaTeX ($...$, $$...$$, mhchem), Mermaid (```mermaid), and Markmap (```markmap). ' +
            'Return ONLY the complete updated Markdown document without wrapping the whole response in an extra markdown fence.',
        },
      }));
      return jsonResponse({ markdown: stripOuterMdFence(response.text ?? '') }, 200, corsHeaders);
    }

    if (mode === 'markdown') {
      if (!prompt && !context && !imagePart) {
        return jsonResponse({ error: 'اكتب وصفاً للمحتوى المطلوب.' }, 400, corsHeaders);
      }
      const formatHint =
        style === 'markmap'
          ? 'ركز على إنشاء خريطة ذهنية غنية بصيغة ```markmap مع عناوين وتفريعات واضحة.'
          : style === 'mermaid'
            ? 'ركز على إنشاء مخطط احترافي بصيغة ```mermaid (flowchart أو sequenceDiagram أو classDiagram أو mindmap) متوافق تماماً مع Mermaid v10.'
            : style === 'math'
              ? 'ركز على الشرح العلمي المنظم مع معادلات دقيقة بصيغة KaTeX ($...$ و $$...$$).'
              : 'أنشئ محتوى Markdown متكامل ومنسق مع عناوين واضحة وجداول أو معادلات KaTeX أو مخططات Mermaid/Markmap عند الحاجة.';

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imagePart) parts.push(imagePart);
      parts.push({
        text: [
          `الطلب: ${prompt || 'لخّص ونظّم هذا المحتوى'}`,
          `توجيه التنسيق: ${formatHint}`,
          context ? `سياق من السبورة:\n${context}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      });

      const response = await generateWithRotation(resolved, userClient, PRIMARY_MODELS, (_model, allowThinking) => ({
        contents: { parts },
        config: {
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          systemInstruction:
            'You create structured, visually clear Arabic-first (or bilingual if requested) documents for Nagy Space. ' +
            'Supported blocks: GFM Markdown, KaTeX math ($...$ and $$...$$), Mermaid v10 (```mermaid ... ``` — avoid unescaped quotes or special brackets inside node labels; quote Arabic labels cleanly like A["النص"]), and Markmap (```markmap ... ``` using # / ## / - hierarchy). ' +
            'Return ONLY the Markdown content directly, ready to render.',
        },
      }));
      return jsonResponse({ markdown: stripOuterMdFence(response.text ?? '') }, 200, corsHeaders);
    }

    if (mode === 'analyze') {
      if (!context && !imagePart && !prompt) {
        return jsonResponse({ error: 'اختر عناصر من السبورة أو أضف سؤالاً للتحليل.' }, 400, corsHeaders);
      }
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imagePart) parts.push(imagePart);
      parts.push({
        text: [
          prompt || 'حلّل هذا المحتوى من السبورة واشرحه بوضوح، ثم استخرج أهم النقاط والخطوات العملية.',
          context ? `النصوص والبيانات المحددة:\n${context}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      });

      const response = await generateWithRotation(resolved, userClient, PRIMARY_MODELS, (_model, allowThinking) => ({
        contents: { parts },
        config: {
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } } : {}),
          systemInstruction:
            'You are an insightful Arabic-first whiteboard analyst for Nagy Space. ' +
            'Analyze sketches, PDF pages, diagrams, or notes. Structure your response in clean Arabic Markdown (headings, bullet points, KaTeX math if relevant, or a task checklist). Keep it sharp, accurate, and practical.',
        },
      }));
      return jsonResponse({ markdown: stripOuterMdFence(response.text ?? '') }, 200, corsHeaders);
    }

    // mode === 'canvas_diagram'
    if (!prompt && !context && !imagePart) {
      return jsonResponse({ error: 'اكتب فكرة المخطط المطلوب رسمه.' }, 400, corsHeaders);
    }

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (imagePart) parts.push(imagePart);
    parts.push({
      text: [
        `أنشئ مخططاً بيانياً منظماً على السبورة حول: ${prompt || 'تنظيم المحتوى المحدد'}`,
        context ? `سياق إضافي:\n${context}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });

    const response = await generateWithRotation(resolved, userClient, PRIMARY_MODELS, (_model, allowThinking) => ({
      contents: { parts },
      config: {
        ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        systemInstruction:
          'You are a spatial diagram architect for an infinite dark-mode whiteboard (Nagy Space). ' +
          'Generate a clean, non-overlapping diagram of 4 to 12 nodes and directed edges in Arabic (unless English is requested). ' +
          'Place nodes cleanly on a 2D coordinate grid inside x: 0..1100, y: 0..760 with generous spacing (at least 60px gap between boxes). ' +
          'Use dark-friendly harmonious hex stroke colors (#7aa2ff, #5fd4a0, #f2c25b, #ff8f8f, #c49bff, #3bc9db) and subtle dark fill colors (#1b2438, #192b27, #2c2519, #2e1d24, #261f38, #192830). ' +
          'Mark 1-2 focal/root nodes with glow: true.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Short diagram title' },
            nodes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  label: { type: Type.STRING, description: 'Concise 1-4 line label inside the shape' },
                  shape: { type: Type.STRING, description: 'One of: rectangle, diamond, ellipse' },
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                  strokeColor: { type: Type.STRING },
                  backgroundColor: { type: Type.STRING },
                  glow: { type: Type.BOOLEAN },
                },
                required: ['id', 'label', 'shape', 'x', 'y', 'width', 'height', 'strokeColor', 'backgroundColor'],
              },
            },
            edges: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  from: { type: Type.STRING },
                  to: { type: Type.STRING },
                },
                required: ['from', 'to'],
              },
            },
          },
          required: ['title', 'nodes', 'edges'],
        },
      },
    }));

    const parsed = parseJsonSafe(response.text ?? '{}');
    return jsonResponse({ diagram: parsed }, 200, corsHeaders);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'حدث خطأ غير متوقع أثناء الاتصال بـ Gemini.';
    const kind = classifyKeyError(err);
    if ((message === 'GEMINI_API_KEY_MISSING' || kind !== 'other') && !resolvedForError?.hasOwnKeys) {
      return jsonResponse(
        { error: TRIAL_EXHAUSTED_MESSAGE, code: 'GEMINI_TRIAL_EXHAUSTED' },
        429,
        corsHeaders
      );
    }
    if (message === 'GEMINI_API_KEY_MISSING') {
      return jsonResponse(
        { error: 'مفتاح Gemini API غير مُهيّأ في أسرار Supabase Edge Functions.' },
        503,
        corsHeaders
      );
    }
    return jsonResponse({ error: message }, kind === 'quota' ? 429 : 502, corsHeaders);
  }
});
