import {
  maskGeminiKey,
  parseGeminiKeys,
  type GeminiKeyEntry,
  type GeminiKeyErrorKind,
} from "./gemini-keys.js";

/**
 * Per-user Gemini keys: encrypted at rest, owner-only.
 *
 * Storage: public.user_gemini_keys (see supabase/migration-user-gemini-keys.sql)
 * holds AES-256-GCM ciphertext only. The encryption secret is a server-only
 * value (NOT a Gemini key): set the SAME random secret as
 * GEMINI_KEYS_ENCRYPTION_SECRET in Vercel env AND Supabase Edge secrets.
 * Without it, stored keys cannot be added/decrypted and the platform
 * fallback key is used instead.
 *
 * Access: every DB call uses the caller's own Supabase JWT against
 * SECURITY DEFINER RPCs scoped to auth.uid(), so a user can only ever touch
 * their own rows. No service-role key is needed on Vercel.
 */

export interface AuthenticatedUser {
  id: string;
  email?: string;
}

export interface StoredGeminiKeyMeta {
  id: string;
  label: string;
  masked: string;
  position: number;
  is_enabled: boolean;
  cooldown_until: string | null;
  last_error_kind: string | null;
  last_used_at: string | null;
  last_success_at: string | null;
  failure_count: number;
  success_count: number;
  created_at: string;
  updated_at: string;
}

function supabaseConfig(): { url: string; anonKey: string } | null {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ""
  ).trim();
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

export function encryptionSecretConfigured(): boolean {
  return Boolean((process.env.GEMINI_KEYS_ENCRYPTION_SECRET || "").trim());
}

async function encryptionKey(): Promise<CryptoKey> {
  const secret = (process.env.GEMINI_KEYS_ENCRYPTION_SECRET || "").trim();
  if (!secret) throw new Error("GEMINI_KEYS_ENCRYPTION_SECRET_MISSING");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(value, "base64");
  const out = new Uint8Array(new ArrayBuffer(buf.length));
  out.set(buf);
  return out;
}

export async function encryptGeminiKey(
  plainKey: string
): Promise<{ ciphertext: string; iv: string; fingerprint: string; maskedLast4: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await encryptionKey(),
    new TextEncoder().encode(plainKey)
  );
  const fpDigest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`nagy-gemini-key:${plainKey}`)
  );
  return {
    ciphertext: toBase64(new Uint8Array(cipher)),
    iv: toBase64(iv),
    fingerprint: Buffer.from(fpDigest).toString("hex"),
    maskedLast4: plainKey.slice(-4),
  };
}

export async function decryptGeminiKey(ciphertext: string, iv: string): Promise<string> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(iv) },
    await encryptionKey(),
    fromBase64(ciphertext)
  );
  return new TextDecoder().decode(plain);
}

export function bearerToken(authHeader: string | string[] | undefined): string {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const match = /^Bearer\s+(.+)$/i.exec((raw || "").trim());
  return match ? match[1].trim() : "";
}

async function supabaseFetch(
  path: string,
  jwt: string,
  init: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data: any }> {
  const config = supabaseConfig();
  if (!config) throw new Error("SUPABASE_NOT_CONFIGURED");
  const res = await fetch(`${config.url}${path}`, {
    method: init.method || "GET",
    headers: {
      apikey: config.anonKey,
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

async function rpc(jwt: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const { ok, status, data } = await supabaseFetch(`/rest/v1/rpc/${name}`, jwt, {
    method: "POST",
    body: args,
  });
  if (!ok) {
    const message =
      (data && typeof data.message === "string" && data.message) || `RPC ${name} failed (${status})`;
    throw new Error(message);
  }
  return data;
}

/** Verify a Supabase JWT and return the user, or null. */
export async function verifySupabaseUser(jwt: string): Promise<AuthenticatedUser | null> {
  if (!jwt || !supabaseConfig()) return null;
  try {
    const { ok, data } = await supabaseFetch("/auth/v1/user", jwt);
    if (!ok || !data?.id) return null;
    return { id: String(data.id), email: typeof data.email === "string" ? data.email : undefined };
  } catch {
    return null;
  }
}

/** Role from the caller's own profile row (RLS own-row), or null. */
export async function getOwnProfileRole(jwt: string, userId: string): Promise<string | null> {
  try {
    const { ok, data } = await supabaseFetch(
      `/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=role,account_status`,
      jwt
    );
    if (!ok || !Array.isArray(data) || !data[0]) return null;
    if (data[0].account_status && data[0].account_status !== "approved") return null;
    return typeof data[0].role === "string" ? data[0].role : null;
  } catch {
    return null;
  }
}

export async function listStoredGeminiKeys(jwt: string): Promise<StoredGeminiKeyMeta[]> {
  const data = await rpc(jwt, "list_my_gemini_keys");
  return Array.isArray(data) ? (data as StoredGeminiKeyMeta[]) : [];
}

export async function addStoredGeminiKeys(
  jwt: string,
  rawKeys: string,
  label: string
): Promise<StoredGeminiKeyMeta[]> {
  const keys = parseGeminiKeys(rawKeys);
  if (keys.length === 0) throw new Error("NO_KEYS_PROVIDED");
  if (keys.length > 10) throw new Error("TOO_MANY_KEYS_AT_ONCE");
  const added: StoredGeminiKeyMeta[] = [];
  for (let i = 0; i < keys.length; i++) {
    const encrypted = await encryptGeminiKey(keys[i]);
    const rows = await rpc(jwt, "upsert_my_gemini_key", {
      p_label: keys.length > 1 && label ? `${label} ${i + 1}` : label || "",
      p_masked_last4: encrypted.maskedLast4,
      p_key_fingerprint: encrypted.fingerprint,
      p_ciphertext: encrypted.ciphertext,
      p_iv: encrypted.iv,
    });
    if (Array.isArray(rows) && rows[0]) added.push(rows[0] as StoredGeminiKeyMeta);
  }
  return added;
}

export async function deleteStoredGeminiKey(jwt: string, id: string): Promise<boolean> {
  return Boolean(await rpc(jwt, "delete_my_gemini_key", { p_id: id }));
}

export async function setStoredGeminiKeyEnabled(
  jwt: string,
  id: string,
  enabled: boolean
): Promise<boolean> {
  return Boolean(
    await rpc(jwt, "set_my_gemini_key_enabled", { p_id: id, p_enabled: enabled })
  );
}

export async function reorderStoredGeminiKeys(jwt: string, ids: string[]): Promise<boolean> {
  return Boolean(await rpc(jwt, "reorder_my_gemini_keys", { p_ids: ids }));
}

/**
 * Load + decrypt the caller's enabled stored keys as rotation entries.
 * Returns [] when unauthenticated, unconfigured, or on any failure — the
 * caller then falls back to legacy/platform keys. Never throws.
 */
export async function loadUserGeminiKeyEntries(jwt: string): Promise<GeminiKeyEntry[]> {
  if (!jwt || !encryptionSecretConfigured() || !supabaseConfig()) return [];
  try {
    const rows = await rpc(jwt, "get_my_gemini_key_ciphertexts");
    if (!Array.isArray(rows)) return [];
    const entries: GeminiKeyEntry[] = [];
    for (const row of rows) {
      try {
        const key = await decryptGeminiKey(String(row.ciphertext), String(row.iv));
        if (!key) continue;
        entries.push({
          key,
          source: "user",
          position: Number(row.position) || entries.length + 1,
          id: String(row.id),
          label: typeof row.label === "string" ? row.label : "",
          cooldownUntil: row.cooldown_until ? Date.parse(String(row.cooldown_until)) : undefined,
        });
      } catch {
        // One undecryptable row (e.g. secret rotated) must not break the rest.
        console.warn(`[gemini-keys] could not decrypt stored key ${maskGeminiKey(String(row.masked || ""))}`);
      }
    }
    return entries;
  } catch {
    return [];
  }
}

/** Persist success/cooldown for a stored user key. Fire-and-forget safe. */
export async function recordUserGeminiKeyResult(
  jwt: string,
  entry: GeminiKeyEntry,
  success: boolean,
  errorKind: GeminiKeyErrorKind | null,
  cooldownSeconds: number
): Promise<void> {
  if (!jwt || entry.source !== "user" || !entry.id) return;
  await rpc(jwt, "record_my_gemini_key_result", {
    p_id: entry.id,
    p_success: success,
    p_error_kind: errorKind,
    p_cooldown_seconds: cooldownSeconds,
  });
}

// ---------------------------------------------------------------------------
// Admin shared trial pool (used by all approved students/teachers first).
// ---------------------------------------------------------------------------

export async function listAdminGeminiKeys(jwt: string): Promise<StoredGeminiKeyMeta[]> {
  const data = await rpc(jwt, "list_admin_gemini_keys");
  return Array.isArray(data) ? (data as StoredGeminiKeyMeta[]) : [];
}

export async function addAdminGeminiKeys(
  jwt: string,
  rawKeys: string,
  label: string
): Promise<StoredGeminiKeyMeta[]> {
  const keys = parseGeminiKeys(rawKeys);
  if (keys.length === 0) throw new Error("NO_KEYS_PROVIDED");
  if (keys.length > 20) throw new Error("TOO_MANY_KEYS_AT_ONCE");
  const added: StoredGeminiKeyMeta[] = [];
  for (let i = 0; i < keys.length; i++) {
    const encrypted = await encryptGeminiKey(keys[i]);
    const rows = await rpc(jwt, "upsert_admin_gemini_key", {
      p_label: keys.length > 1 && label ? `${label} ${i + 1}` : label || "",
      p_masked_last4: encrypted.maskedLast4,
      p_key_fingerprint: encrypted.fingerprint,
      p_ciphertext: encrypted.ciphertext,
      p_iv: encrypted.iv,
    });
    if (Array.isArray(rows) && rows[0]) added.push(rows[0] as StoredGeminiKeyMeta);
  }
  return added;
}

export async function deleteAdminGeminiKey(jwt: string, id: string): Promise<boolean> {
  return Boolean(await rpc(jwt, "delete_admin_gemini_key", { p_id: id }));
}

export async function setAdminGeminiKeyEnabled(
  jwt: string,
  id: string,
  enabled: boolean
): Promise<boolean> {
  return Boolean(await rpc(jwt, "set_admin_gemini_key_enabled", { p_id: id, p_enabled: enabled }));
}

export async function reorderAdminGeminiKeys(jwt: string, ids: string[]): Promise<boolean> {
  return Boolean(await rpc(jwt, "reorder_admin_gemini_keys", { p_ids: ids }));
}

/** Load + decrypt the admin trial pool. Returns [] on any failure. */
export async function loadAdminGeminiKeyEntries(jwt: string): Promise<GeminiKeyEntry[]> {
  if (!jwt || !encryptionSecretConfigured() || !supabaseConfig()) return [];
  try {
    const rows = await rpc(jwt, "get_admin_gemini_key_ciphertexts");
    if (!Array.isArray(rows)) return [];
    const entries: GeminiKeyEntry[] = [];
    for (const row of rows) {
      try {
        const key = await decryptGeminiKey(String(row.ciphertext), String(row.iv));
        if (!key) continue;
        entries.push({
          key,
          source: "admin",
          position: Number(row.position) || entries.length + 1,
          id: String(row.id),
          label: typeof row.label === "string" ? row.label : "",
          cooldownUntil: row.cooldown_until ? Date.parse(String(row.cooldown_until)) : undefined,
        });
      } catch {
        console.warn("[gemini-keys] could not decrypt an admin trial key");
      }
    }
    return entries;
  } catch {
    return [];
  }
}
