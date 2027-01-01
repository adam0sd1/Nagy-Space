import { getGeminiKeyPoolStatus } from "./gemini-keys.js";
import type { ServiceResult } from "./gemini-service.js";
import {
  addAdminGeminiKeys,
  addStoredGeminiKeys,
  deleteAdminGeminiKey,
  deleteStoredGeminiKey,
  encryptionSecretConfigured,
  getOwnProfileRole,
  listAdminGeminiKeys,
  listStoredGeminiKeys,
  reorderAdminGeminiKeys,
  reorderStoredGeminiKeys,
  setAdminGeminiKeyEnabled,
  setStoredGeminiKeyEnabled,
  verifySupabaseUser,
} from "./user-gemini-keys.js";

/**
 * CRUD for stored Gemini keys.
 * - scope "own": the signed-in teacher/student/admin manages only their keys.
 * - scope "admin": shared trial pool, approved admins only (also enforced
 *   inside the DB RPCs).
 * Responses contain masked metadata only — never key material.
 */
export async function handleGeminiKeysRequest(
  scope: "own" | "admin",
  method: string,
  rawBody: unknown,
  authToken: string
): Promise<ServiceResult> {
  const user = await verifySupabaseUser(authToken);
  if (!user) {
    return { status: 401, body: { error: "Σ سجّل دخولك الأول عشان تدير مفاتيحك." } };
  }
  if (scope === "admin") {
    const role = await getOwnProfileRole(authToken, user.id);
    if (role !== "admin") {
      return { status: 403, body: { error: "Σ مفاتيح التجربة العامة يديرها مدير المنصة بس." } };
    }
  }
  const body = (rawBody && typeof rawBody === "object" ? rawBody : {}) as Record<string, unknown>;
  const list = () =>
    scope === "admin" ? listAdminGeminiKeys(authToken) : listStoredGeminiKeys(authToken);

  try {
    if (method === "GET") {
      const keys = await list();
      return {
        status: 200,
        body: {
          keys,
          totalKeys: keys.length,
          readyKeys: keys.filter(
            (k) => k.is_enabled && (!k.cooldown_until || Date.parse(k.cooldown_until) <= Date.now())
          ).length,
          encryptionConfigured: encryptionSecretConfigured(),
          ...(scope === "admin" ? { platform: getGeminiKeyPoolStatus() } : {}),
        },
      };
    }

    if (!encryptionSecretConfigured()) {
      return {
        status: 503,
        body: {
          error:
            "Σ حفظ المفاتيح مش مهيأ على الخادم لسه (GEMINI_KEYS_ENCRYPTION_SECRET). كلّم مدير المنصة.",
          code: "GEMINI_KEYS_ENCRYPTION_SECRET_MISSING",
        },
      };
    }

    if (method === "POST") {
      const rawKeys = typeof body.keys === "string" ? body.keys : "";
      const label = typeof body.label === "string" ? body.label.trim().slice(0, 60) : "";
      if (!rawKeys.trim()) {
        return { status: 400, body: { error: "Σ الصق مفتاح Gemini واحد على الأقل." } };
      }
      const added =
        scope === "admin"
          ? await addAdminGeminiKeys(authToken, rawKeys, label)
          : await addStoredGeminiKeys(authToken, rawKeys, label);
      return { status: 200, body: { ok: true, added, keys: await list() } };
    }

    if (method === "PATCH") {
      const action = typeof body.action === "string" ? body.action : "";
      if (action === "reorder" && Array.isArray(body.ids)) {
        const ids = body.ids.filter((x): x is string => typeof x === "string");
        if (scope === "admin") await reorderAdminGeminiKeys(authToken, ids);
        else await reorderStoredGeminiKeys(authToken, ids);
        return { status: 200, body: { ok: true, keys: await list() } };
      }
      const id = typeof body.id === "string" ? body.id : "";
      if (action === "set_enabled" && id) {
        const enabled = body.enabled !== false;
        const done =
          scope === "admin"
            ? await setAdminGeminiKeyEnabled(authToken, id, enabled)
            : await setStoredGeminiKeyEnabled(authToken, id, enabled);
        if (!done) return { status: 404, body: { error: "Σ المفتاح ده مش موجود." } };
        return { status: 200, body: { ok: true, keys: await list() } };
      }
      return { status: 400, body: { error: "Σ طلب غير صالح." } };
    }

    if (method === "DELETE") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return { status: 400, body: { error: "Σ حدد المفتاح المطلوب حذفه." } };
      const done =
        scope === "admin"
          ? await deleteAdminGeminiKey(authToken, id)
          : await deleteStoredGeminiKey(authToken, id);
      if (!done) return { status: 404, body: { error: "Σ المفتاح ده مش موجود." } };
      return { status: 200, body: { ok: true, keys: await list() } };
    }

    return { status: 405, body: { error: "Σ طريقة الطلب غير مدعومة." } };
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (/GEMINI_KEY_LIMIT_REACHED/.test(message)) {
      return {
        status: 400,
        body: {
          error:
            scope === "admin"
              ? "Σ وصلت لحد مفاتيح التجربة العامة (20 مفتاح). احذف مفتاح قديم الأول."
              : "Σ وصلت لحد مفاتيحك (10 مفاتيح). احذف مفتاح قديم الأول.",
        },
      };
    }
    if (/Admin only/.test(message)) {
      return { status: 403, body: { error: "Σ مفاتيح التجربة العامة يديرها مدير المنصة بس." } };
    }
    if (/function .* does not exist|Could not find the function/i.test(message)) {
      return {
        status: 503,
        body: {
          error: "Σ جدول المفاتيح لسه ما اتفعّلش في قاعدة البيانات. كلّم مدير المنصة.",
          code: "GEMINI_KEYS_MIGRATION_MISSING",
        },
      };
    }
    console.error("[gemini-keys] unexpected error:", err);
    return { status: 502, body: { error: "Σ مقدرناش نكمل العملية دلوقتي، جرّب تاني." } };
  }
}
