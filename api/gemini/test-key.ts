import type { ServerResponse } from "node:http";
import { handleGeminiTestKeyRequest } from "../../server/gemini-service.js";
import {
  friendlyArabicError,
  readJsonBody,
  sendJson,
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
      sendJson(res, 405, { ok: false, error: friendlyArabicError(405) });
      return;
    }
    const body = await readJsonBody(req);
    const rawHeaderKey = req.headers["x-gemini-api-key"];
    const headerKey = typeof rawHeaderKey === "string" ? rawHeaderKey : "";
    const bodyKey = typeof body.apiKey === "string" ? body.apiKey : "";
    const result = await handleGeminiTestKeyRequest((headerKey || bodyKey).trim());
    sendJson(res, result.status, result.body);
  } catch (err) {
    // Log details server-side only; clients always get friendly Arabic JSON.
    console.error("[api/gemini/test-key] unexpected error:", err);
    sendJson(res, 500, { ok: false, error: friendlyArabicError(500) });
  }
}
