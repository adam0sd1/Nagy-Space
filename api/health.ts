import type { IncomingMessage, ServerResponse } from "node:http";

export interface ServerlessRequest extends IncomingMessage {
  body?: unknown;
}

const ARABIC_RE = /[\u0600-\u06FF]/;

/** Friendly, user-facing Arabic error. Never expose raw/HTML error text. */
export function friendlyArabicError(status: number): string {
  if (status === 405) return "Σ طريقة الطلب غير مدعومة.";
  if (status === 429) return "Σ تم تجاوز حد الاستخدام المؤقت. حاول مرة أخرى بعد قليل.";
  if (status === 503) return "Σ الخدمة غير مُهيأة على الخادم حالياً. حاول مرة أخرى لاحقاً.";
  if (status >= 500) return "Σ تعذر إتمام الطلب حالياً بسبب مشكلة مؤقتة في الخادم. حاول مرة أخرى بعد قليل.";
  return "Σ تعذر إتمام الطلب. تأكد من البيانات وحاول مرة أخرى.";
}

/**
 * Replace a non-Arabic (raw/technical) `error` string in a result payload
 * with a friendly Arabic message, preserving the rest of the payload shape.
 */
export function sanitizeErrorPayload(
  status: number,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const error = payload?.error;
  if (typeof error === "string" && error.trim() && !ARABIC_RE.test(error)) {
    return { ...payload, error: friendlyArabicError(status) };
  }
  return payload;
}

export function setCorsHeaders(req: ServerlessRequest, res: ServerResponse): void {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "*";
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-gemini-api-key, authorization");
  res.setHeader("Vary", "Origin");
}

export function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(sanitizeErrorPayload(status, payload)));
}

/** Always respond with JSON (never HTML/raw text), even on unexpected failure. */
export function sendJsonError(res: ServerResponse, status: number, error?: string): void {
  try {
    sendJson(res, status, { error: error && ARABIC_RE.test(error) ? error : friendlyArabicError(status) });
  } catch {
    // Headers may already be sent; nothing safe left to write.
    try {
      if (!res.writableEnded) res.end();
    } catch {
      /* ignore */
    }
  }
}

export async function readJsonBody(req: ServerlessRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === "object") {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === "string") {
    try {
      const parsed = JSON.parse(req.body);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export default function handler(req: ServerlessRequest, res: ServerResponse): void {
  try {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }
    sendJson(res, 200, { ok: true, runtime: "vercel" });
  } catch (err) {
    console.error("[api/health] unexpected error:", err);
    sendJsonError(res, 500);
  }
}
