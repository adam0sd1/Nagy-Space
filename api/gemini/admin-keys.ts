import type { ServerResponse } from "node:http";
import { handleGeminiKeysRequest } from "../../server/gemini-keys-handler.js";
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
    if (!["GET", "POST", "PATCH", "DELETE"].includes(req.method || "")) {
      sendJsonError(res, 405);
      return;
    }
    const rawAuth = req.headers["authorization"];
    const authToken =
      typeof rawAuth === "string" && /^Bearer\s+/i.test(rawAuth)
        ? rawAuth.replace(/^Bearer\s+/i, "").trim()
        : "";
    const body = req.method === "GET" ? {} : await readJsonBody(req);
    const result = await handleGeminiKeysRequest("admin", req.method || "GET", body, authToken);
    sendJson(res, result.status, result.body);
  } catch (err) {
    console.error("[api/gemini/admin-keys.ts] unexpected error:", err);
    sendJsonError(res, 500, friendlyArabicError(500));
  }
}
