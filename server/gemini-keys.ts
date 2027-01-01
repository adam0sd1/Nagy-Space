import { GoogleGenAI } from "@google/genai";

/**
 * Gemini API key pool with automatic rotation.
 *
 * Configure on Vercel (server) and/or Supabase Edge secrets:
 *   GEMINI_API_KEYS=key1,key2,key3      (comma / semicolon / newline separated)
 *   GEMINI_API_KEY=key1                 (single-key fallback, still supported)
 * GOOGLE_GENERATIVE_AI_API_KEY / GOOGLE_API_KEY are also accepted as fallbacks.
 *
 * A personal key (or comma-separated list) sent by the user in the
 * x-gemini-api-key header forms its own pool and never falls through to the
 * server pool, so a user's quota is never silently replaced by the platform's.
 *
 * Rotation: keys are tried in order. A quota (429 / RESOURCE_EXHAUSTED),
 * permission (403 / PERMISSION_DENIED) or invalid-key failure puts that key
 * into cooldown and the next key is tried immediately for the same request.
 * Cooldown state is cached in-process (per serverless instance) keyed by a
 * hash of the key — raw keys are never logged or returned.
 */

export type GeminiKeySource =
  | "admin"
  | "user"
  | "GEMINI_API_KEYS"
  | "GEMINI_API_KEY"
  | "GOOGLE_GENERATIVE_AI_API_KEY"
  | "GOOGLE_API_KEY"
  | "personal";

export interface GeminiKeyEntry {
  key: string;
  source: GeminiKeySource;
  /** 1-based position inside its source list. */
  position: number;
  /** DB row id for per-user stored keys (never the key itself). */
  id?: string;
  label?: string;
  /** Persisted cooldown from the DB, epoch ms. */
  cooldownUntil?: number;
}

export type GeminiKeyErrorKind = "quota" | "permission" | "invalid_key" | "other";

interface GeminiKeyState {
  cooldownUntil: number;
  lastErrorKind: GeminiKeyErrorKind | null;
  lastErrorAt: number | null;
  lastSuccessAt: number | null;
  failures: number;
  successes: number;
  rotations: number;
}

const PLACEHOLDERS = new Set(["MY_GEMINI_API_KEY", "YOUR_GEMINI_API_KEY", "GEMINI_API_KEY"]);

const stateStore: Map<string, GeminiKeyState> = (() => {
  const g = globalThis as Record<string, unknown>;
  const existing = g.__nagyGeminiKeyState as Map<string, GeminiKeyState> | undefined;
  if (existing) return existing;
  const created = new Map<string, GeminiKeyState>();
  g.__nagyGeminiKeyState = created;
  return created;
})();

/** Non-reversible-ish fingerprint so raw keys never sit in maps/logs. */
function fingerprint(key: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 + c, 0x85ebca6b) ^ (h2 >>> 13);
  }
  return `${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}.${key.length}`;
}

export function maskGeminiKey(key: string): string {
  const clean = key.trim();
  if (clean.length <= 4) return "••••";
  return `••••${clean.slice(-4)}`;
}

/** Split a comma/semicolon/newline separated key list; dedupe; drop placeholders. */
export function parseGeminiKeys(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,\n;]+/)) {
    const clean = part.trim().replace(/^["']|["']$/g, "").trim();
    if (!clean || PLACEHOLDERS.has(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/** Legacy browser-stored personal key(s) sent via header. */
export function resolvePersonalKeyEntries(overrideKey?: string): GeminiKeyEntry[] {
  return parseGeminiKeys(overrideKey).map((key, i) => ({
    key,
    source: "personal" as const,
    position: i + 1,
  }));
}

/**
 * Platform fallback pool from server env (GEMINI_API_KEYS, then single-key
 * fallbacks). Per-user stored keys are resolved separately and always tried
 * BEFORE this pool; see resolveGeminiEntries in gemini-service.
 */
export function resolveGeminiKeyPool(): GeminiKeyEntry[] {
  const pool: GeminiKeyEntry[] = [];
  const seen = new Set<string>();
  const sources: Array<[GeminiKeySource, string | undefined]> = [
    ["GEMINI_API_KEYS", process.env.GEMINI_API_KEYS],
    ["GEMINI_API_KEY", process.env.GEMINI_API_KEY],
    ["GOOGLE_GENERATIVE_AI_API_KEY", process.env.GOOGLE_GENERATIVE_AI_API_KEY],
    ["GOOGLE_API_KEY", process.env.GOOGLE_API_KEY],
  ];
  for (const [source, raw] of sources) {
    parseGeminiKeys(raw).forEach((key, i) => {
      if (seen.has(key)) return;
      seen.add(key);
      pool.push({ key, source, position: i + 1 });
    });
  }
  return pool;
}

export function resolveServerGeminiKey(overrideKey?: string): string {
  return resolvePersonalKeyEntries(overrideKey)[0]?.key ?? resolveGeminiKeyPool()[0]?.key ?? "";
}

export function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

export function getAiClient(overrideKey?: string): GoogleGenAI {
  const apiKey = resolveServerGeminiKey(overrideKey);
  if (!apiKey) throw new Error("GEMINI_API_KEY_MISSING");
  return createGeminiClient(apiKey);
}

function stateFor(entry: GeminiKeyEntry): GeminiKeyState {
  const id = fingerprint(entry.key);
  let state = stateStore.get(id);
  if (state && entry.cooldownUntil && entry.cooldownUntil > state.cooldownUntil) {
    state.cooldownUntil = entry.cooldownUntil;
  }
  if (!state) {
    state = {
      cooldownUntil: 0,
      lastErrorKind: null,
      lastErrorAt: null,
      lastSuccessAt: null,
      failures: 0,
      successes: 0,
      rotations: 0,
    };
    if (entry.cooldownUntil) state.cooldownUntil = entry.cooldownUntil;
    stateStore.set(id, state);
  }
  return state;
}

export function extractGeminiErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === "object") {
    const anyErr = err as Record<string, unknown>;
    if (typeof anyErr.message === "string") return anyErr.message;
    const status = anyErr.status ?? anyErr.code;
    if (status !== undefined) return `${String(status)} ${JSON.stringify(anyErr).slice(0, 500)}`;
  }
  return String(err || "");
}

function errorStatus(err: unknown): number | null {
  if (err && typeof err === "object") {
    const anyErr = err as Record<string, unknown>;
    for (const field of ["status", "code", "statusCode"]) {
      const value = Number(anyErr[field]);
      if (Number.isFinite(value) && value >= 100 && value < 600) return value;
    }
  }
  const match = /\b(400|401|403|429)\b/.exec(extractGeminiErrorMessage(err));
  return match ? Number(match[1]) : null;
}

/** Classify failures that should rotate to the next key. */
export function classifyGeminiKeyError(err: unknown): GeminiKeyErrorKind {
  const message = extractGeminiErrorMessage(err);
  const status = errorStatus(err);
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate.?limit|too many requests/i.test(message)) {
    return "quota";
  }
  if (/API_KEY_INVALID|API key not valid|invalid api key|API key expired/i.test(message)) {
    return "invalid_key";
  }
  if (status === 403 || status === 401 || /PERMISSION_DENIED|permission denied|unauthenticated/i.test(message)) {
    return "permission";
  }
  return "other";
}

export function isRotatableGeminiError(err: unknown): boolean {
  return classifyGeminiKeyError(err) !== "other";
}

export function geminiKeyCooldownMs(kind: GeminiKeyErrorKind, err: unknown): number {
  // Honour an explicit retryDelay from Google when present (e.g. "37s").
  const message = extractGeminiErrorMessage(err);
  const retry = /retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i.exec(message);
  if (retry) {
    const ms = Math.round(Number(retry[1]) * 1000);
    if (Number.isFinite(ms) && ms > 0) return Math.min(Math.max(ms, 5_000), 3_600_000);
  }
  const envMs = Number(process.env.GEMINI_KEY_COOLDOWN_MS);
  if (Number.isFinite(envMs) && envMs >= 0) return envMs;
  // Quota windows are usually per-minute or per-day: park 5 minutes, then the
  // key is retried (and re-parked if still exhausted). Permission/invalid keys
  // rarely heal quickly, so park them longer.
  return kind === "quota" ? 5 * 60_000 : 30 * 60_000;
}

function markFailure(entry: GeminiKeyEntry, err: unknown): GeminiKeyErrorKind {
  const kind = classifyGeminiKeyError(err);
  const state = stateFor(entry);
  state.failures += 1;
  state.lastErrorKind = kind;
  state.lastErrorAt = Date.now();
  if (kind !== "other") {
    state.cooldownUntil = Date.now() + geminiKeyCooldownMs(kind, err);
    state.rotations += 1;
  }
  return kind;
}

function markSuccess(entry: GeminiKeyEntry): void {
  const state = stateFor(entry);
  state.successes += 1;
  state.lastSuccessAt = Date.now();
  state.cooldownUntil = 0;
  state.lastErrorKind = null;
}

/**
 * Run an operation against the key pool, rotating to the next key on
 * quota/permission/invalid-key failures. Keys in cooldown are skipped while
 * any healthy key exists; if every key is cooling down, they are still tried
 * in earliest-cooldown-expiry order (quota may have reset) rather than
 * failing the request outright.
 */
export type GeminiKeyResultRecorder = (
  entry: GeminiKeyEntry,
  success: boolean,
  errorKind: GeminiKeyErrorKind | null,
  cooldownSeconds: number
) => void | Promise<void>;

export async function runWithGeminiKeyRotation<T>(
  entries: GeminiKeyEntry[],
  operation: (ai: GoogleGenAI, entry: GeminiKeyEntry, attempt: number) => Promise<T>,
  recordResult?: GeminiKeyResultRecorder
): Promise<T> {
  // Dedupe identical keys (e.g. user key == platform key) keeping first slot.
  const seen = new Set<string>();
  const pool = entries.filter((e) => {
    if (!e.key || seen.has(e.key)) return false;
    seen.add(e.key);
    return true;
  });
  if (pool.length === 0) throw new Error("GEMINI_API_KEY_MISSING");

  const now = Date.now();
  const ordered = [...pool].sort((a, b) => {
    const aCool = stateFor(a).cooldownUntil;
    const bCool = stateFor(b).cooldownUntil;
    const aReady = aCool <= now ? 0 : 1;
    const bReady = bCool <= now ? 0 : 1;
    if (aReady !== bReady) return aReady - bReady;
    if (aReady === 1 && aCool !== bCool) return aCool - bCool;
    return pool.indexOf(a) - pool.indexOf(b);
  });

  let lastErr: unknown;
  for (let attempt = 0; attempt < ordered.length; attempt++) {
    const entry = ordered[attempt];
    try {
      const result = await operation(createGeminiClient(entry.key), entry, attempt);
      markSuccess(entry);
      if (recordResult) void Promise.resolve(recordResult(entry, true, null, 0)).catch(() => {});
      return result;
    } catch (err) {
      lastErr = err;
      const kind = markFailure(entry, err);
      if (recordResult) {
        const secs = kind === "other" ? 0 : Math.ceil(geminiKeyCooldownMs(kind, err) / 1000);
        void Promise.resolve(recordResult(entry, false, kind, secs)).catch(() => {});
      }
      if (kind === "other" || attempt === ordered.length - 1) throw err;
      // Quota/permission/invalid on this key: rotate to the next one now.
      console.warn(
        `[gemini-keys] key ${entry.source}#${entry.position} (${maskGeminiKey(entry.key)}) ` +
          `failed (${kind}); rotating to next key (${attempt + 2}/${ordered.length}).`
      );
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(extractGeminiErrorMessage(lastErr));
}

export interface GeminiKeyStatus {
  index: number;
  source: GeminiKeySource;
  position: number;
  masked: string;
  state: "ready" | "cooldown";
  cooldownUntil: string | null;
  cooldownSecondsLeft: number;
  lastErrorKind: GeminiKeyErrorKind | null;
  lastErrorAt: string | null;
  lastSuccessAt: string | null;
  failures: number;
  successes: number;
  rotations: number;
}

export interface GeminiKeyPoolStatus {
  configured: boolean;
  totalKeys: number;
  readyKeys: number;
  cooldownKeys: number;
  sources: Record<string, number>;
  keys: GeminiKeyStatus[];
  /** Cooldown/success counters live in this server instance's memory only. */
  scope: "server-instance";
  checkedAt: string;
}

/** Masked pool status for the admin UI. Never includes raw key material. */
export function getGeminiKeyPoolStatus(): GeminiKeyPoolStatus {
  const pool = resolveGeminiKeyPool();
  const now = Date.now();
  const sources: Record<string, number> = {};
  const keys = pool.map((entry, i) => {
    sources[entry.source] = (sources[entry.source] ?? 0) + 1;
    const state = stateFor(entry);
    const cooling = state.cooldownUntil > now;
    return {
      index: i + 1,
      source: entry.source,
      position: entry.position,
      masked: maskGeminiKey(entry.key),
      state: cooling ? ("cooldown" as const) : ("ready" as const),
      cooldownUntil: cooling ? new Date(state.cooldownUntil).toISOString() : null,
      cooldownSecondsLeft: cooling ? Math.ceil((state.cooldownUntil - now) / 1000) : 0,
      lastErrorKind: state.lastErrorKind,
      lastErrorAt: state.lastErrorAt ? new Date(state.lastErrorAt).toISOString() : null,
      lastSuccessAt: state.lastSuccessAt ? new Date(state.lastSuccessAt).toISOString() : null,
      failures: state.failures,
      successes: state.successes,
      rotations: state.rotations,
    };
  });
  return {
    configured: pool.length > 0,
    totalKeys: pool.length,
    readyKeys: keys.filter((k) => k.state === "ready").length,
    cooldownKeys: keys.filter((k) => k.state === "cooldown").length,
    sources,
    keys,
    scope: "server-instance",
    checkedAt: new Date(now).toISOString(),
  };
}
