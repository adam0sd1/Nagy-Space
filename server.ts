import "dotenv/config";
import express from "express";
import path from "path";
import {
  handleGeminiAssistRequest,
  handleGeminiGenerateQuestionsRequest,
  handleGeminiTestKeyRequest
} from "./server/gemini-service";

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

app.post("/api/gemini/assist", async (req, res) => {
  const headerKey = typeof req.headers["x-gemini-api-key"] === "string" ? req.headers["x-gemini-api-key"] : "";
  const result = await handleGeminiAssistRequest(req.body, headerKey);
  res.status(result.status).json(result.body);
});

app.post("/api/gemini/generate-questions", async (req, res) => {
  const headerKey = typeof req.headers["x-gemini-api-key"] === "string" ? req.headers["x-gemini-api-key"] : "";
  const result = await handleGeminiGenerateQuestionsRequest(req.body, headerKey);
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
