import { BOARD_ASSETS_BUCKET, supabase } from './supabase.js';

export type SupportedImageMime = 'image/jpeg' | 'image/png' | 'image/svg+xml';

const BLOCKED_SVG_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'foreignobject',
  'meta',
  'link',
  'base',
  'applet'
]);

const URL_ATTRS = new Set(['href', 'xlink:href', 'src', 'poster']);

export function isSafeMediaUrl(url: string | null | undefined): boolean {
  const clean = (url || '').trim();
  if (!clean) return false;
  if (/^https?:\/\//i.test(clean)) return true;
  if (/^data:image\/(jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/i.test(clean)) return true;
  if (/^data:image\/svg\+xml(;charset=[^,;]+)?(;base64)?,/i.test(clean)) return true;
  return false;
}

export function detectMediaMimeFromUrl(url: string | null | undefined): SupportedImageMime | null {
  const clean = (url || '').trim().toLowerCase();
  if (!clean) return null;
  if (clean.startsWith('data:image/svg+xml') || clean.endsWith('.svg')) return 'image/svg+xml';
  if (clean.startsWith('data:image/png') || clean.endsWith('.png')) return 'image/png';
  if (clean.startsWith('data:image/jpeg') || clean.startsWith('data:image/jpg') || clean.endsWith('.jpg') || clean.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  return 'image/png';
}

/**
 * Strictly sanitizes an SVG document string so scripts, event handlers,
 * foreignObject, and unsafe URIs are stripped before saving or rendering.
 */
export function sanitizeSvgString(rawSvg: string): string {
  const trimmed = (rawSvg || '').trim();
  if (!trimmed || !/<svg[\s>]/i.test(trimmed)) {
    throw new Error('ملف SVG غير صالح.');
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(trimmed, 'image/svg+xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('تعذر قراءة بنية ملف SVG.');
  }

  const root = doc.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg') {
    throw new Error('الملف لا يحتوي على عنصر جذر SVG صحيح.');
  }

  const walkAndClean = (el: Element) => {
    const children = Array.from(el.children);
    for (const child of children) {
      const tag = (child.localName || child.nodeName).toLowerCase();
      if (BLOCKED_SVG_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      walkAndClean(child);
    }

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();

      if (name.startsWith('on') || name === 'formaction') {
        el.removeAttribute(attr.name);
        continue;
      }

      if (URL_ATTRS.has(name) || name.endsWith(':href')) {
        const safeRef =
          val.startsWith('#') ||
          /^https?:\/\//i.test(val) ||
          /^data:image\/(png|jpeg|jpg);base64,/i.test(val);
        if (!safeRef) {
          el.removeAttribute(attr.name);
        }
      }

      if (name === 'style' && /expression\s*\(|javascript:|url\s*\(\s*['"]?\s*javascript:/i.test(val)) {
        el.removeAttribute(attr.name);
      }
    }
  };

  walkAndClean(root);
  if (!root.getAttribute('xmlns')) {
    root.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }

  const serializer = new XMLSerializer();
  return serializer.serializeToString(root);
}

export function svgToSafeDataUrl(sanitizedSvg: string): string {
  const bytes = new TextEncoder().encode(sanitizedSvg);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

function readFileAsDataUrl(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
    reader.readAsDataURL(file);
  });
}

function inferMimeType(file: File): SupportedImageMime | null {
  const type = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();
  if (type === 'image/jpeg' || type === 'image/jpg' || name.endsWith('.jpg') || name.endsWith('.jpeg')) {
    return 'image/jpeg';
  }
  if (type === 'image/png' || name.endsWith('.png')) {
    return 'image/png';
  }
  if (type === 'image/svg+xml' || name.endsWith('.svg')) {
    return 'image/svg+xml';
  }
  return null;
}

/**
 * Validates, sanitizes (for SVG), optionally uploads JPEG/PNG/SVG to Supabase Storage,
 * and falls back cleanly to a validated data URL if storage upload is unavailable.
 */
export async function processQuestionImageUpload(
  file: File,
  ownerId: string
): Promise<{ mediaUrl: string; mediaType: SupportedImageMime }> {
  const mime = inferMimeType(file);
  if (!mime) {
    throw new Error('صيغ الصور المدعومة فقط هي: JPEG و PNG و SVG.');
  }
  if (file.size > 2.5 * 1024 * 1024) {
    throw new Error('حجم الصورة يجب ألا يتجاوز 2.5 ميجابايت.');
  }

  let uploadBlob: Blob = file;
  let fallbackDataUrl = '';

  if (mime === 'image/svg+xml') {
    const rawSvg = await file.text();
    const cleanSvg = sanitizeSvgString(rawSvg);
    uploadBlob = new Blob([cleanSvg], { type: 'image/svg+xml' });
    fallbackDataUrl = svgToSafeDataUrl(cleanSvg);
  } else {
    fallbackDataUrl = await readFileAsDataUrl(file);
  }

  if (supabase && ownerId) {
    const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'svg';
    const path = `assessments/${ownerId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    try {
      const { error } = await supabase.storage.from(BOARD_ASSETS_BUCKET).upload(path, uploadBlob, {
        contentType: mime,
        upsert: false
      });
      if (!error) {
        const { data: pub } = supabase.storage.from(BOARD_ASSETS_BUCKET).getPublicUrl(path);
        if (pub?.publicUrl) {
          return { mediaUrl: pub.publicUrl, mediaType: mime };
        }
      }
    } catch {
      // Fall back cleanly to sanitized data URL
    }
  }

  return { mediaUrl: fallbackDataUrl, mediaType: mime };
}
