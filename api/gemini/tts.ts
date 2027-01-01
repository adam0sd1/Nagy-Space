import type { ServerResponse } from "node:http";
import { handleGeminiTtsRequest } from "../../server/gemini-service.js";
import {
  friendlyArabicError,
  readJsonBody,
  sendJson,
  sendJsonError,
  setCorsHeaders,
  type ServerlessRequest,
} from "../health.js";

export default async function handler(req: ServerlessRequest, res: ServerResponse): Promise<void> {
  try {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method !== "POST") {
      sendJsonError(res, 405);
      return;
    }
    const body = await readJsonBody(req);
    const rawHeaderKey = req.headers["x-gemini-api-key"];
    const headerKey = typeof rawHeaderKey === "string" ? rawHeaderKey : "";
    const rawAuth = req.headers["authorization"];
    const authToken =
      typeof rawAuth === "string" && /^Bearer\s+/i.test(rawAuth)
        ? rawAuth.replace(/^Bearer\s+/i, "").trim()
        : "";
    if (!authToken && !headerKey) {
      sendJson(res, 401, { error: "Σ سجّل دخولك الأول عشان تستخدم صوت سيجما (Σ)." });
      return;
    }
    const result = await handleGeminiTtsRequest(body, { overrideKey: headerKey, authToken });
    sendJson(res, result.status, result.body);
  } catch (err) {
    console.error("[api/gemini/tts.ts] unexpected error:", err);
    sendJsonError(res, 500, friendlyArabicError(500));
  }
}
