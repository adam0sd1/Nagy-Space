import "dotenv/config";
import express from "express";
import path from "path";
import {
  handleGeminiAssistRequest,
  handleGeminiGenerateQuestionsRequest,
  handleGeminiTestKeyRequest,
  handleGeminiTtsRequest
} from "./server/gemini-service";
import { handleGeminiKeysRequest } from "./server/gemini-keys-handler";

function resolvePort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--port" && args[i + 1]) {
      const p = Number(args[i + 1]);
      if (Number.isFinite(p) && p > 0) return p;
    } else if (args[i].startsWith("--port=")) {
      const p = Number(args[i].slice(7));
      if (Number.isFinite(p) && p > 0) return p;
    }
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (process.env.NODE_ENV !== "production" || (envPort && nginxPort && envPort === nginxPort)) {
    return Number(process.env.DEFAULT_APP_PORT) || 3000;
  }
  return envPort || 3000;
}

const PORT = resolvePort();
const DIST_DIR = path.resolve(process.cwd(), "dist");

const app = express();
app.use(express.json({ limit: "12mb" }));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, runtime: "express" });
});

app.post("/api/gemini/test-key", async (req, res) => {
  const headerKey = typeof req.headers["x-gemini-api-key"] === "string" ? req.headers["x-gemini-api-key"] : "";
  const bodyKey = req.body && typeof req.body.apiKey === "string" ? req.body.apiKey : "";
  const result = await handleGeminiTestKeyRequest((headerKey || bodyKey).trim());
  res.status(result.status).json(result.body);
});

function geminiAuth(req: any) {
  const headerKey = typeof req.headers["x-gemini-api-key"] === "string" ? req.headers["x-gemini-api-key"] : "";
  const rawAuth = typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : "";
  const authToken = /^Bearer\s+/i.test(rawAuth) ? rawAuth.replace(/^Bearer\s+/i, "").trim() : "";
  return { overrideKey: headerKey, authToken };
}

app.post("/api/gemini/assist", async (req, res) => {
  const result = await handleGeminiAssistRequest(req.body, geminiAuth(req));
  res.status(result.status).json(result.body);
});

app.post("/api/gemini/generate-questions", async (req, res) => {
  const result = await handleGeminiGenerateQuestionsRequest(req.body, geminiAuth(req));
  res.status(result.status).json(result.body);
});

app.post("/api/gemini/tts", async (req, res) => {
  const auth = geminiAuth(req);
  if (!auth.authToken && !auth.overrideKey) {
    res.status(401).json({ error: "Σ سجّل دخولك الأول عشان تستخدم صوت سيجما (Σ)." });
    return;
  }
  const result = await handleGeminiTtsRequest(req.body, auth);
  res.status(result.status).json(result.body);
});

app.all("/api/gemini/keys", async (req, res) => {
  const result = await handleGeminiKeysRequest("own", req.method, req.body, geminiAuth(req).authToken);
  res.status(result.status).json(result.body);
});

app.all("/api/gemini/admin-keys", async (req, res) => {
  const result = await handleGeminiKeysRequest("admin", req.method, req.body, geminiAuth(req).authToken);
  res.status(result.status).json(result.body);
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        allowedHosts: true,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(DIST_DIR, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Nagy Space server listening on http://localhost:${PORT}`);
  });
}

startServer();
