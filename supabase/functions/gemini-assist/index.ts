import { createClient } from 'npm:@supabase/supabase-js@^2.119.2';
import { GoogleGenAI, ThinkingLevel, Type } from 'npm:@google/genai@^3.6.1';

type AssistMode =
  | 'markdown'
  | 'canvas_diagram'
  | 'analyze'
  | 'polish_text'
  | 'fix_markdown'
  | 'suggest_title';

const ALLOWED_MODES = new Set<AssistMode>([
  'markdown',
  'canvas_diagram',
  'analyze',
  'polish_text',
  'fix_markdown',
  'suggest_title',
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

function getAiClient(overrideKey?: string): GoogleGenAI {
  const apiKey = (overrideKey || Deno.env.get('GEMINI_API_KEY') || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY_MISSING');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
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
    const ai = getAiClient(userApiKey);

    if (mode === 'suggest_title') {
      if (!context) {
        return jsonResponse({ error: 'لا يوجد محتوى كافٍ لاقتراح عنوان.' }, 400, corsHeaders);
      }
      const response = await generateWithFallback(ai, FAST_MODELS, (model, allowThinking) => ({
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
      const response = await generateWithFallback(ai, FAST_MODELS, (model, allowThinking) => ({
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
      const response = await generateWithFallback(ai, PRIMARY_MODELS, (_model, allowThinking) => ({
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

      const response = await generateWithFallback(ai, PRIMARY_MODELS, (_model, allowThinking) => ({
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

      const response = await generateWithFallback(ai, PRIMARY_MODELS, (_model, allowThinking) => ({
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

    const response = await generateWithFallback(ai, PRIMARY_MODELS, (_model, allowThinking) => ({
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
    if (message === 'GEMINI_API_KEY_MISSING') {
      return jsonResponse(
        { error: 'مفتاح Gemini API غير مُهيّأ في أسرار Supabase Edge Functions.' },
        503,
        corsHeaders
      );
    }
    return jsonResponse({ error: message }, 502, corsHeaders);
  }
});
