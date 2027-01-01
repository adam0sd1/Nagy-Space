import { GoogleGenAI, Modality, ThinkingLevel, Type, type GenerateContentResponse } from "@google/genai";
import {
  classifyGeminiKeyError,
  createGeminiClient,
  getGeminiKeyPoolStatus,
  maskGeminiKey,
  parseGeminiKeys,
  resolveGeminiKeyPool,
  resolvePersonalKeyEntries,
  runWithGeminiKeyRotation,
  type GeminiKeyEntry,
} from "./gemini-keys.js";
import {
  loadAdminGeminiKeyEntries,
  loadUserGeminiKeyEntries,
  recordUserGeminiKeyResult,
} from "./user-gemini-keys.js";

export { getGeminiKeyPoolStatus };

export interface GeminiRequestAuth {
  /** Legacy browser-stored personal key(s) from x-gemini-api-key header. */
  overrideKey?: string;
  /** Supabase JWT of the signed-in teacher/student/admin, when present. */
  authToken?: string;
}

export const GEMINI_TRIAL_EXHAUSTED_MESSAGE =
  "Σ خلصت مفاتيح التجربة المجانية بتاعة المنصة دلوقتي. عشان تكمل استخدام مميزات الذكاء الاصطناعي، دخّل مفاتيح Gemini بتاعتك من «الإعدادات ← مفاتيح سيجما Σ» — تقدر تضيف أكتر من مفتاح وهيتبدلوا تلقائيًا لما واحد يخلص.";

interface ResolvedEntries {
  entries: GeminiKeyEntry[];
  hasOwnKeys: boolean;
  hasAdminKeys: boolean;
}

/**
 * Key priority for every AI feature:
 * 1) admin shared trial pool, 2) the user's own stored keys,
 * 3) legacy browser personal key, 4) platform env fallback.
 */
async function resolveGeminiEntries(auth: GeminiRequestAuth): Promise<ResolvedEntries> {
  const jwt = (auth.authToken || "").trim();
  const [adminEntries, userEntries] = jwt
    ? await Promise.all([loadAdminGeminiKeyEntries(jwt), loadUserGeminiKeyEntries(jwt)])
    : [[], []];
  const personalEntries = resolvePersonalKeyEntries(auth.overrideKey);
  return {
    entries: [...adminEntries, ...userEntries, ...personalEntries, ...resolveGeminiKeyPool()],
    hasOwnKeys: userEntries.length > 0 || personalEntries.length > 0,
    hasAdminKeys: adminEntries.length > 0,
  };
}

function recorderFor(auth: GeminiRequestAuth) {
  const jwt = (auth.authToken || "").trim();
  return (entry: GeminiKeyEntry, success: boolean, kind: any, cooldownSeconds: number) =>
    recordUserGeminiKeyResult(jwt, entry, success, kind, cooldownSeconds);
}

/** Map a final failure, prompting for own keys when the trial pool is done. */
function mapFinalGeminiError(err: unknown, resolved: ResolvedEntries): ServiceResult {
  const kind = classifyGeminiKeyError(err);
  const missing = extractErrorMessage(err) === "GEMINI_API_KEY_MISSING";
  if ((missing || kind !== "other") && !resolved.hasOwnKeys) {
    return {
      status: 429,
      body: { error: GEMINI_TRIAL_EXHAUSTED_MESSAGE, code: "GEMINI_TRIAL_EXHAUSTED" },
    };
  }
  return mapGeminiError(err);
}


export type AssistMode =
  | "markdown"
  | "canvas_diagram"
  | "analyze"
  | "polish_text"
  | "fix_markdown"
  | "suggest_title"
  | "agent_turn";

const ALLOWED_MODES = new Set<AssistMode>([
  "markdown",
  "canvas_diagram",
  "analyze",
  "polish_text",
  "fix_markdown",
  "suggest_title",
  "agent_turn",
]);

const ALLOWED_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

const PRIMARY_MODELS = ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-2.5-flash"];
const FAST_MODELS = ["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-2.5-flash"];

export interface AssistBody {
  mode?: unknown;
  prompt?: unknown;
  context?: unknown;
  style?: unknown;
  imageBase64?: unknown;
  imageMimeType?: unknown;
}

export interface ServiceResult {
  status: number;
  body: Record<string, unknown>;
}

function asTrimmedString(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function stripOuterMdFence(raw: string): string {
  const md = (raw || "").trim();
  const match = /^```(?:markdown|md)?\r?\n([\s\S]*?)\r?\n?```$/i.exec(md);
  return match ? match[1].trim() : md;
}

function parseJsonSafe(raw: string): unknown {
  const txt = (raw || "{}").trim();
  try {
    return JSON.parse(txt);
  } catch {
    const fenced = /^```(?:json)?\r?\n([\s\S]*?)\r?\n?```$/i.exec(txt);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = txt.indexOf("{");
    const end = txt.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(txt.slice(start, end + 1));
    }
    throw new Error("تعذر قراءة صيغة الاستجابة من Gemini.");
  }
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object" && "message" in err && typeof (err as any).message === "string") {
    return (err as any).message;
  }
  return String(err || "حدث خطأ غير متوقع أثناء الاتصال بـ Gemini.");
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
  buildParams: (model: string, allowThinking: boolean) => {
    contents: any;
    config?: Record<string, any>;
  }
): Promise<GenerateContentResponse> {
  let lastErr: unknown;
  for (const model of models) {
    for (const allowThinking of [true, false]) {
      const built = buildParams(model, allowThinking);
      try {
        // Per-attempt timeout: a hung/slow model must not eat the whole
        // serverless budget (60s) — fall through to the next model instead.
        return await Promise.race([
          ai.models.generateContent({
            model,
            contents: built.contents,
            ...(built.config ? { config: built.config } : {}),
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("GEMINI_ATTEMPT_TIMEOUT")), 20000)
          ),
        ]);
      } catch (err) {
        lastErr = err;
        const msg = extractErrorMessage(err);
        if (allowThinking && built.config?.thinkingConfig && isThinkingConfigUnsupportedError(msg)) {
          continue;
        }
        if (isModelNotFoundError(msg) || msg === "GEMINI_ATTEMPT_TIMEOUT") {
          break;
        }
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(extractErrorMessage(lastErr));
}

async function generateWithRotation(
  resolved: ResolvedEntries,
  auth: GeminiRequestAuth,
  models: string[],
  buildParams: (model: string, allowThinking: boolean) => {
    contents: any;
    config?: Record<string, any>;
  }
): Promise<GenerateContentResponse> {
  return runWithGeminiKeyRotation(
    resolved.entries,
    (ai) => generateWithFallback(ai, models, buildParams),
    recorderFor(auth)
  );
}

function mapGeminiError(err: unknown): ServiceResult {
  const message = extractErrorMessage(err);
  if (message === "GEMINI_API_KEY_MISSING") {
    return {
      status: 503,
      body: {
        error: "خدمة Gemini غير مُهيأة على الخادم حالياً. يرجى ضبط مفتاح GEMINI_API_KEY في Settings > Secrets.",
      },
    };
  }
  if (/API_KEY_INVALID|API key not valid|invalid api key/i.test(message)) {
    return {
      status: 400,
      body: { error: "مفتاح Gemini API غير صالح. تأكد من صحة المفتاح في Settings > Secrets أو الإعدادات." },
    };
  }
  if (/PERMISSION_DENIED|\b403\b/i.test(message)) {
    return {
      status: 403,
      body: { error: "تم رفض الصلاحية (403) من خدمة Gemini. تأكد من تفعيل Generative Language API للمفتاح." },
    };
  }
  if (/RESOURCE_EXHAUSTED|\b429\b|quota/i.test(message)) {
    return {
      status: 429,
      body: { error: "تم تجاوز حد الاستخدام المؤقت لخدمة Gemini (429)." },
    };
  }
  if (isModelNotFoundError(message)) {
    return {
      status: 404,
      body: { error: "النموذج المطلوب غير متاح حالياً (404)." },
    };
  }
  if (message === "GEMINI_ATTEMPT_TIMEOUT") {
    return {
      status: 504,
      body: { error: "سيجما (Σ) أخد وقت أطول من اللازم — جرّب تاني بعد شوية." },
    };
  }
  return { status: 502, body: { error: message } };
}

export async function handleGeminiTestKeyRequest(candidateKey: string): Promise<ServiceResult> {
  const keys = parseGeminiKeys(candidateKey);
  if (keys.length === 0) {
    return { status: 400, body: { ok: false, error: "أدخل مفتاح Gemini API أولاً." } };
  }
  const results: Array<{ masked: string; ok: boolean; errorKind?: string }> = [];
  for (const key of keys) {
    try {
      const ai = createGeminiClient(key);
      await generateWithFallback(ai, FAST_MODELS, () => ({ contents: "Reply with OK" }));
      results.push({ masked: maskGeminiKey(key), ok: true });
    } catch (err) {
      results.push({
        masked: maskGeminiKey(key),
        ok: false,
        errorKind: classifyGeminiKeyError(err),
      });
    }
  }
  const passed = results.filter((r) => r.ok).length;
  if (passed === results.length) {
    return { status: 200, body: { ok: true, tested: results.length, passed, keys: results } };
  }
  return {
    status: passed > 0 ? 200 : 400,
    body: {
      ok: passed > 0,
      tested: results.length,
      passed,
      keys: results,
      error:
        passed > 0
          ? `اشتغل ${passed} من ${results.length} مفتاح. راجع المفاتيح اللي ما اشتغلتش.`
          : "المفاتيح دي ما اشتغلتش. تأكد منها أو جرّب مفاتيح تانية.",
    },
  };
}

export async function handleGeminiAssistRequest(
  rawBody: unknown,
  auth: GeminiRequestAuth = {}
): Promise<ServiceResult> {
  const resolved = await resolveGeminiEntries(auth);
  try {
    const body = (rawBody && typeof rawBody === "object" ? rawBody : {}) as AssistBody;
    const mode =
      typeof body.mode === "string" && ALLOWED_MODES.has(body.mode as AssistMode)
        ? (body.mode as AssistMode)
        : null;

    if (!mode) {
      return { status: 400, body: { error: "نوع الطلب غير صالح." } };
    }

    const prompt = asTrimmedString(body.prompt, 8000);
    const context = asTrimmedString(body.context, 24000);
    const style = asTrimmedString(body.style, 80);

    let imagePart: { inlineData: { mimeType: string; data: string } } | null = null;
    if (typeof body.imageBase64 === "string" && body.imageBase64.length > 0) {
      const mimeType =
        typeof body.imageMimeType === "string" && ALLOWED_MIMES.has(body.imageMimeType)
          ? body.imageMimeType
          : "image/png";
      const cleanB64 = body.imageBase64
        .replace(/^data:image\/[a-z+]+;base64,/i, "")
        .replace(/\s+/g, "");
      if (cleanB64.length > 10_000_000) {
        return { status: 400, body: { error: "حجم الصورة المرفقة كبير جداً." } };
      }
      if (!/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
        return { status: 400, body: { error: "صيغة الصورة غير صالحة." } };
      }
      imagePart = { inlineData: { mimeType, data: cleanB64 } };
    }

    if (mode === "agent_turn") {
      if (!prompt && !context) {
        return { status: 400, body: { error: "لا يوجد سياق للحصة ليتفاعل معه الوكيل." } };
      }
      const response = await generateWithRotation(resolved, auth, FAST_MODELS, (model, allowThinking) => ({
        contents: [
          `تعليمات الشخصية والدور:\n${prompt}`,
          context ? `سياق الحصة الحالي:\n${context}` : "",
          "اختر إجراءً واحدًا فقط مناسبًا الآن. اكتب بالعربية المصرية الطبيعية المناسبة لطالب ثانوي، قصيرًا وواضحًا. لا تدّعِ أنك إنسان؛ أنت وكيل ذكاء اصطناعي ظاهر للجميع. لا تكرر ما قيل. إن لم يكن التدخل مفيدًا اختر none.",
        ].filter(Boolean).join("\n\n"),
        config: {
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          systemInstruction:
            "You are a live-class AI agent participant in Nagy Space (Arabic physics classes). " +
            "Decide ONE action: speak (voice), chat, raise_hand, reaction, poll_answer, draw (board text/markdown), create_poll, or none. " +
            "Student agents answer/ask like a real student of the given preset level (excellent/average/shy-playful) and may be wrong when average/shy. " +
            "Assistant agents help: answer chat questions, summarize, suggest questions. Teacher agents explain step by step and may draw/create polls. " +
            "text = what to say/write (Egyptian Arabic, max ~60 words). speak=true if it should be voiced. " +
            "reaction one of applause/likes/hearts/understood/confused/question/fire or empty. " +
            "pollChoice = 0-based option index when answering a poll, else -1. " +
            "boardText = short markdown to put on board when action=draw. pollQuestion/pollOptions (2-4) when action=create_poll.",
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              action: { type: Type.STRING },
              text: { type: Type.STRING },
              speak: { type: Type.BOOLEAN },
              reaction: { type: Type.STRING },
              pollChoice: { type: Type.NUMBER },
              boardText: { type: Type.STRING },
              pollQuestion: { type: Type.STRING },
              pollOptions: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["action", "text", "speak", "reaction", "pollChoice", "boardText", "pollQuestion", "pollOptions"],
          },
        },
      }));
      const parsed = parseJsonSafe(response.text ?? "{}");
      return { status: 200, body: { agent: parsed } };
    }

    if (mode === "suggest_title") {
      if (!context) {
        return { status: 400, body: { error: "لا يوجد محتوى كافٍ لاقتراح عنوان." } };
      }
      const response = await generateWithRotation(resolved, auth, FAST_MODELS, (model, allowThinking) => ({
        contents: `اقترح عنواناً قصيراً وواضحاً (من 2 إلى 5 كلمات فقط، بدون علامات تنصيص أو ترقيم) للوحة بيضاء تحتوي على:\n${context}`,
        config: {
          ...(allowThinking && model === "gemini-3.5-flash-lite"
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
            : allowThinking && model === "gemini-4-hydrogen"
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          systemInstruction:
            "You name Arabic and bilingual digital whiteboards concisely. Return ONLY the plain title text, 2 to 5 words, matching the dominant language (Arabic if Arabic is present).",
        },
      }));
      const title = (response.text ?? "").replace(/[\r\n"«»*#]+/g, " ").trim().slice(0, 60);
      return { status: 200, body: { title } };
    }

    if (mode === "polish_text") {
      if (!prompt && !context) {
        return { status: 400, body: { error: "أدخل النص المراد تحسينه." } };
      }
      const instruction = style || "improve";
      const response = await generateWithRotation(resolved, auth, FAST_MODELS, (model, allowThinking) => ({
        contents: `المطلوب (${instruction}):\n${prompt || context}`,
        config: {
          ...(allowThinking && model === "gemini-3.5-flash-lite"
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
            : allowThinking && model === "gemini-4-hydrogen"
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          systemInstruction:
            "You are an expert Arabic & bilingual editor for whiteboard notes. " +
            "Improve clarity, spelling, and phrasing concisely while preserving the author's meaning and technical terms. " +
            "Return ONLY the revised text without introductions or explanations.",
        },
      }));
      return { status: 200, body: { text: (response.text ?? "").trim() } };
    }

    if (mode === "fix_markdown") {
      if (!context) {
        return { status: 400, body: { error: "المحرر فارغ." } };
      }
      const taskNote =
        prompt || "أصلح أي أخطاء في صياغة Mermaid أو KaTeX أو Markmap وحسّن تنسيق Markdown دون تغيير المعنى.";
      const response = await generateWithRotation(resolved, auth, PRIMARY_MODELS, (_model, allowThinking) => ({
        contents: `التعليمات: ${taskNote}\n\nالمحتوى الحالي:\n${context}`,
        config: {
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          systemInstruction:
            "You are a technical Markdown editor for Nagy Space supporting GFM, KaTeX ($...$, $$...$$, mhchem), Mermaid (```mermaid), and Markmap (```markmap). " +
            "Return ONLY the complete updated Markdown document without wrapping the whole response in an extra markdown fence.",
        },
      }));
      return { status: 200, body: { markdown: stripOuterMdFence(response.text ?? "") } };
    }

    if (mode === "markdown") {
      if (!prompt && !context && !imagePart) {
        return { status: 400, body: { error: "اكتب وصفاً للمحتوى المطلوب." } };
      }
      const formatHint =
        style === "markmap"
          ? "ركز على إنشاء خريطة ذهنية غنية بصيغة ```markmap مع عناوين وتفريعات واضحة."
          : style === "mermaid"
            ? "ركز على إنشاء مخطط احترافي بصيغة ```mermaid (flowchart أو sequenceDiagram أو classDiagram أو mindmap) متوافق تماماً مع Mermaid v10."
            : style === "math"
              ? "ركز على الشرح العلمي المنظم مع معادلات دقيقة بصيغة KaTeX ($...$ و $$...$$)."
              : "أنشئ محتوى Markdown متكامل ومنسق مع عناوين واضحة وجداول أو معادلات KaTeX أو مخططات Mermaid/Markmap عند الحاجة.";

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imagePart) parts.push(imagePart);
      parts.push({
        text: [
          `الطلب: ${prompt || "لخّص ونظّم هذا المحتوى"}`,
          `توجيه التنسيق: ${formatHint}`,
          context ? `سياق من السبورة:\n${context}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      });

      const response = await generateWithRotation(resolved, auth, PRIMARY_MODELS, (_model, allowThinking) => ({
        contents: { parts },
        config: {
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          systemInstruction:
            "You create structured, visually clear Arabic-first (or bilingual if requested) documents for Nagy Space. " +
            'Supported blocks: GFM Markdown, KaTeX math ($...$ and $$...$$), Mermaid v10 (```mermaid ... ``` — avoid unescaped quotes or special brackets inside node labels; quote Arabic labels cleanly like A["النص"]), and Markmap (```markmap ... ``` using # / ## / - hierarchy). ' +
            "Return ONLY the Markdown content directly, ready to render.",
        },
      }));
      return { status: 200, body: { markdown: stripOuterMdFence(response.text ?? "") } };
    }

    if (mode === "analyze") {
      if (!context && !imagePart && !prompt) {
        return { status: 400, body: { error: "اختر عناصر من السبورة أو أضف سؤالاً للتحليل." } };
      }
      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
      if (imagePart) parts.push(imagePart);
      parts.push({
        text: [
          prompt || "حلّل هذا المحتوى من السبورة واشرحه بوضوح، ثم استخرج أهم النقاط والخطوات العملية.",
          context ? `النصوص والبيانات المحددة:\n${context}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      });

      const response = await generateWithRotation(resolved, auth, PRIMARY_MODELS, (_model, allowThinking) => ({
        contents: { parts },
        config: {
          // LOW, not MEDIUM: MEDIUM on the primary model exceeded the 60s
          // serverless limit (student «اسأل سيجما» timed out live, 504).
          ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
          systemInstruction:
            "You are an insightful Arabic-first whiteboard analyst for Nagy Space. " +
            "Analyze sketches, PDF pages, diagrams, or notes. Structure your response in clean Arabic Markdown (headings, bullet points, KaTeX math if relevant, or a task checklist). Keep it sharp, accurate, and practical.",
        },
      }));
      return { status: 200, body: { markdown: stripOuterMdFence(response.text ?? "") } };
    }

    // mode === 'canvas_diagram'
    if (!prompt && !context && !imagePart) {
      return { status: 400, body: { error: "اكتب فكرة المخطط المطلوب رسمه." } };
    }
    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (imagePart) parts.push(imagePart);
    parts.push({
      text: [
        `أنشئ مخططاً بيانياً منظماً على السبورة حول: ${prompt || "تنظيم المحتوى المحدد"}`,
        context ? `سياق إضافي:\n${context}` : "",
      ]
        .filter(Boolean)
        .join("\n\n"),
    });

    const response = await generateWithRotation(resolved, auth, PRIMARY_MODELS, (_model, allowThinking) => ({
      contents: { parts },
      config: {
        ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        systemInstruction:
          "You are a spatial diagram architect for an infinite dark-mode whiteboard (Nagy Space). " +
          "Generate a clean, non-overlapping diagram of 4 to 12 nodes and directed edges in Arabic (unless English is requested). " +
          "Place nodes cleanly on a 2D coordinate grid inside x: 0..1100, y: 0..760 with generous spacing (at least 60px gap between boxes). " +
          "Use dark-friendly harmonious hex stroke colors (#7aa2ff, #5fd4a0, #f2c25b, #ff8f8f, #c49bff, #3bc9db) and subtle dark fill colors (#1b2438, #192b27, #2c2519, #2e1d24, #261f38, #192830). " +
          "Mark 1-2 focal/root nodes with glow: true.",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: "Short diagram title" },
            nodes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  label: { type: Type.STRING, description: "Concise 1-4 line label inside the shape" },
                  shape: { type: Type.STRING, description: "One of: rectangle, diamond, ellipse" },
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                  strokeColor: { type: Type.STRING },
                  backgroundColor: { type: Type.STRING },
                  glow: { type: Type.BOOLEAN },
                },
                required: ["id", "label", "shape", "x", "y", "width", "height", "strokeColor", "backgroundColor"],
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
                required: ["from", "to"],
              },
            },
          },
          required: ["title", "nodes", "edges"],
        },
      },
    }));

    const parsed = parseJsonSafe(response.text ?? "{}");
    return { status: 200, body: { diagram: parsed } };
  } catch (err) {
    return mapFinalGeminiError(err, resolved);
  }
}

export interface GenerateQuestionsBody {
  topic?: unknown;
  subject?: unknown;
  gradeLevel?: unknown;
  language?: unknown;
  difficulty?: unknown;
  count?: unknown;
  questionTypes?: unknown;
  includeMathLatex?: unknown;
}

const VALID_Q_TYPES = new Set([
  "mcq_single",
  "mcq_multi",
  "true_false",
  "fill_blank",
  "short_answer",
  "essay",
  "matching",
  "ordering",
  "numeric",
]);

function makeClientSafeId(prefix: string, idx: number): string {
  return `${prefix}-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function handleGeminiGenerateQuestionsRequest(
  rawBody: unknown,
  auth: GeminiRequestAuth = {}
): Promise<ServiceResult> {
  const resolved = await resolveGeminiEntries(auth);
  try {
    const body = (rawBody && typeof rawBody === "object" ? rawBody : {}) as GenerateQuestionsBody;
    const topic = asTrimmedString(body.topic, 12000);
    if (!topic) {
      return { status: 400, body: { error: "أدخل موضوع الدرس أو النص المطلوب توليد الأسئلة منه." } };
    }

    const subject = asTrimmedString(body.subject, 120) || "عام";
    const gradeLevel = asTrimmedString(body.gradeLevel, 120);
    const language =
      body.language === "en" || body.language === "bilingual" ? body.language : "ar";
    const difficulty =
      body.difficulty === "easy" || body.difficulty === "hard" || body.difficulty === "mixed"
        ? body.difficulty
        : "medium";
    const rawCount = Number(body.count);
    const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(20, Math.round(rawCount))) : 5;
    const includeMathLatex = body.includeMathLatex !== false;

    const requestedTypes = Array.isArray(body.questionTypes)
      ? body.questionTypes.filter((t): t is string => typeof t === "string" && VALID_Q_TYPES.has(t))
      : [];
    const types = requestedTypes.length ? requestedTypes : ["mcq_single", "true_false", "fill_blank", "short_answer"];


    const langInstruction =
      language === "en"
        ? "Write all questions, options, and explanations in clear academic English."
        : language === "bilingual"
          ? "Write questions primarily in Arabic with standard international scientific symbols and English terminology where helpful."
          : "اكتب جميع الأسئلة والخيارات والشروحات باللغة العربية الفصحى التعليمية الواضحة.";

    const mathInstruction = includeMathLatex
      ? "Whenever formulas, equations, physics laws, vectors, fractions, powers, roots, or chemical expressions appear, format them in valid KaTeX LaTeX wrapped cleanly in $...$ (inline) or $$...$$ (display), e.g., $F = m \\cdot a$ or $$v^2 = v_0^2 + 2a\\Delta x$$. Avoid broken backslashes."
      : "Keep mathematical expressions simple and readable.";

    const promptText = [
      `أنشئ ${count} سؤالاً تعليمياً عالي الجودة.`,
      `المادة: ${subject}`,
      gradeLevel ? `المرحلة / الصف: ${gradeLevel}` : "",
      `مستوى الصعوبة: ${difficulty}`,
      `أنواع الأسئلة المطلوبة (وزّع بينها): ${types.join(", ")}`,
      `الموضوع أو محتوى الدرس:\n${topic}`,
    ]
      .filter(Boolean)
      .join("\n");

    const response = await generateWithRotation(resolved, auth, PRIMARY_MODELS, (_model, allowThinking) => ({
      contents: promptText,
      config: {
        ...(allowThinking ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        systemInstruction:
          "You are an expert curriculum & physics/math/science assessment designer for Nagy Space. " +
          langInstruction +
          " " +
          mathInstruction +
          " Rules per type: " +
          "1) mcq_single: provide 4 options in options[], exact 1 option with isCorrect=true. " +
          "2) mcq_multi: provide 4-5 options in options[], 2+ options with isCorrect=true. " +
          "3) true_false: provide 2 options ('صحيح' and 'خطأ' or True/False), mark exact 1 isCorrect=true. " +
          "4) fill_blank: use '_____' in prompt for the blank, and put accepted exact answers in acceptedAnswers[]. " +
          "5) short_answer: clear short question and acceptedAnswers[] list of concise answers. " +
          "6) essay: open-ended/derivation/explanation question with rubric/model answer in modelAnswer. " +
          "7) numeric: physics/math calculation problem with numericValue, numericTolerance (default 0.05), numericUnit. " +
          "8) ordering: orderedItems[] in the EXACT correct sequence (3-5 items). " +
          "9) matching: matchingPairs[] array of {left, right} (3-5 pairs). " +
          "Always provide an educational explanation and reasonable points (1 to 5).",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  type: { type: Type.STRING },
                  prompt: { type: Type.STRING },
                  difficulty: { type: Type.STRING },
                  points: { type: Type.NUMBER },
                  explanation: { type: Type.STRING },
                  options: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        text: { type: Type.STRING },
                        isCorrect: { type: Type.BOOLEAN },
                      },
                      required: ["text", "isCorrect"],
                    },
                  },
                  acceptedAnswers: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  modelAnswer: { type: Type.STRING },
                  numericValue: { type: Type.NUMBER },
                  numericTolerance: { type: Type.NUMBER },
                  numericUnit: { type: Type.STRING },
                  orderedItems: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  matchingPairs: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        left: { type: Type.STRING },
                        right: { type: Type.STRING },
                      },
                      required: ["left", "right"],
                    },
                  },
                },
                required: ["type", "prompt", "points"],
              },
            },
          },
          required: ["questions"],
        },
      },
    }));

    const parsed = parseJsonSafe(response.text ?? "{}") as { questions?: any[] };
    const rawList = Array.isArray(parsed?.questions) ? parsed.questions : [];

    const normalized = rawList.map((raw, idx) => {
      const qType = VALID_Q_TYPES.has(String(raw?.type)) ? String(raw.type) : "mcq_single";
      const qId = makeClientSafeId("aiq", idx);
      const diff =
        raw?.difficulty === "easy" || raw?.difficulty === "hard" ? raw.difficulty : "medium";
      const points = Math.max(0.5, Math.min(100, Number(raw?.points) || 1));

      if (qType === "mcq_single" || qType === "mcq_multi" || qType === "true_false") {
        const rawOpts = Array.isArray(raw?.options) ? raw.options : [];
        const fallbackOpts =
          qType === "true_false"
            ? [
                { text: language === "en" ? "True" : "صحيح", isCorrect: true },
                { text: language === "en" ? "False" : "خطأ", isCorrect: false },
              ]
            : [
                { text: "أ", isCorrect: true },
                { text: "ب", isCorrect: false },
              ];
        const sourceOpts = rawOpts.length >= 2 ? rawOpts : fallbackOpts;
        const options = sourceOpts.map((o: any, oi: number) => ({
          id: `opt-${oi + 1}`,
          text: String(o?.text || `خيار ${oi + 1}`).trim(),
          isCorrect: Boolean(o?.isCorrect),
        }));
        if (!options.some((o: any) => o.isCorrect) && options.length > 0) {
          options[0].isCorrect = true;
        }
        const correctIds = options.filter((o: any) => o.isCorrect).map((o: any) => o.id);
        return {
          id: qId,
          type: qType,
          prompt: String(raw?.prompt || "").trim(),
          options,
          correctAnswer: qType === "mcq_multi" ? correctIds : correctIds[0] || options[0]?.id,
          explanation: String(raw?.explanation || "").trim(),
          points,
          difficulty: diff,
          timeLimitSec: 30,
          source: "ai",
        };
      }

      if (qType === "fill_blank" || qType === "short_answer") {
        const accepted = Array.isArray(raw?.acceptedAnswers)
          ? raw.acceptedAnswers.map((s: any) => String(s || "").trim()).filter(Boolean)
          : [];
        return {
          id: qId,
          type: qType,
          prompt: String(raw?.prompt || "").trim(),
          options: [],
          correctAnswer: accepted.length ? accepted : [String(raw?.modelAnswer || "").trim()].filter(Boolean),
          explanation: String(raw?.explanation || "").trim(),
          points,
          difficulty: diff,
          timeLimitSec: 45,
          source: "ai",
        };
      }

      if (qType === "numeric") {
        const val = Number(raw?.numericValue);
        return {
          id: qId,
          type: "numeric",
          prompt: String(raw?.prompt || "").trim(),
          options: [],
          correctAnswer: {
            value: Number.isFinite(val) ? val : 0,
            tolerance: Number.isFinite(Number(raw?.numericTolerance))
              ? Math.abs(Number(raw.numericTolerance))
              : 0.05,
            unit: String(raw?.numericUnit || "").trim(),
          },
          explanation: String(raw?.explanation || "").trim(),
          points,
          difficulty: diff,
          timeLimitSec: 60,
          source: "ai",
        };
      }

      if (qType === "ordering") {
        const items = (Array.isArray(raw?.orderedItems) ? raw.orderedItems : [])
          .map((t: any, i: number) => ({ id: `ord-${i + 1}`, text: String(t || "").trim() }))
          .filter((x: any) => x.text.length > 0);
        return {
          id: qId,
          type: "ordering",
          prompt: String(raw?.prompt || "").trim(),
          options: [],
          orderingItems: items,
          correctAnswer: items.map((x: any) => x.id),
          explanation: String(raw?.explanation || "").trim(),
          points,
          difficulty: diff,
          timeLimitSec: 60,
          source: "ai",
        };
      }

      if (qType === "matching") {
        const pairs = (Array.isArray(raw?.matchingPairs) ? raw.matchingPairs : [])
          .map((p: any, i: number) => ({
            id: `pair-${i + 1}`,
            left: String(p?.left || "").trim(),
            right: String(p?.right || "").trim(),
          }))
          .filter((p: any) => p.left && p.right);
        return {
          id: qId,
          type: "matching",
          prompt: String(raw?.prompt || "").trim(),
          options: [],
          matchingPairs: pairs,
          correctAnswer: pairs,
          explanation: String(raw?.explanation || "").trim(),
          points,
          difficulty: diff,
          timeLimitSec: 60,
          source: "ai",
        };
      }

      return {
        id: qId,
        type: "essay",
        prompt: String(raw?.prompt || "").trim(),
        options: [],
        correctAnswer: String(raw?.modelAnswer || raw?.explanation || "").trim(),
        explanation: String(raw?.explanation || "").trim(),
        points,
        difficulty: diff,
        timeLimitSec: 120,
        source: "ai",
      };
    });

    return { status: 200, body: { questions: normalized } };
  } catch (err) {
    return mapFinalGeminiError(err, resolved);
  }
}

/**
 * Gemini TTS (Arabic/Egyptian voice for the AI agent), same key priority and
 * rotation as every other AI feature. Returns base64 PCM audio + mime type;
 * the client/agent wraps it into a playable/virtual-mic track.
 */
export async function handleGeminiTtsRequest(
  rawBody: unknown,
  auth: GeminiRequestAuth = {}
): Promise<ServiceResult> {
  const resolved = await resolveGeminiEntries(auth);
  try {
    const body = (rawBody && typeof rawBody === "object" ? rawBody : {}) as Record<string, unknown>;
    const text = asTrimmedString(body.text, 4000);
    if (!text) return { status: 400, body: { error: "اكتب النص المطلوب نطقه أولاً." } };
    const voiceName = asTrimmedString(body.voiceName, 60) || "Kore";
    const style = asTrimmedString(body.style, 300);
    const model =
      asTrimmedString(body.model, 80) ||
      (process.env.GEMINI_TTS_MODEL || "").trim() ||
      "gemini-2.5-flash-preview-tts";
    const prompt = style
      ? `${style}\n\nSay the following in Egyptian Arabic, naturally and warmly:\n${text}`
      : `Say the following in Egyptian Arabic, naturally and warmly:\n${text}`;
    const response = await runWithGeminiKeyRotation(
      resolved.entries,
      async (ai) =>
        Promise.race([
          ai.models.generateContent({
            model,
            contents: prompt,
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName } },
              },
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("GEMINI_ATTEMPT_TIMEOUT")), 45000)
          ),
        ]),
      recorderFor(auth)
    );
    const part: any = (response as any)?.candidates?.[0]?.content?.parts?.find(
      (p: any) => p?.inlineData?.data
    );
    if (!part?.inlineData?.data) {
      return { status: 502, body: { error: "Σ ما وصلناش صوت من Gemini، جرّب تاني." } };
    }
    return {
      status: 200,
      body: {
        audioBase64: part.inlineData.data,
        mimeType: part.inlineData.mimeType || "audio/L16;codec=pcm;rate=24000",
        model,
        voiceName,
      },
    };
  } catch (err) {
    return mapFinalGeminiError(err, resolved);
  }
}
