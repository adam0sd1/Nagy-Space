import type { ServerResponse } from "node:http";
import { handleGeminiGenerateQuestionsRequest } from "../../server/gemini-service";
import { readJsonBody, sendJson, setCorsHeaders, type ServerlessRequest } from "../health";

export default async function handler(req: ServerlessRequest, res: ServerResponse): Promise<void> {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed." });
    return;
  }
  const body = await readJsonBody(req);
  const rawHeaderKey = req.headers["x-gemini-api-key"];
  const headerKey = typeof rawHeaderKey === "string" ? rawHeaderKey : "";
  const result = await handleGeminiGenerateQuestionsRequest(body, headerKey);
  sendJson(res, result.status, result.body);
}
