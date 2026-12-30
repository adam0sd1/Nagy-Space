export type MediaPermissionKind = 'microphone' | 'camera' | 'screen';
export type PermissionStateValue = 'granted' | 'denied' | 'prompt' | 'unsupported';

export class MediaRequestError extends Error {
  code: 'POLICY_BLOCKED' | 'CANCELLED' | 'UNSUPPORTED' | 'DEVICE_ERROR';
  constructor(
    message: string,
    code: 'POLICY_BLOCKED' | 'CANCELLED' | 'UNSUPPORTED' | 'DEVICE_ERROR' = 'DEVICE_ERROR'
  ) {
    super(message);
    this.name = 'MediaRequestError';
    this.code = code;
  }
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  try {
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {}
    });
  } catch {}
}

export function isDisplayCapturePolicyBlocked(err: unknown): boolean {
  if (err instanceof MediaRequestError && err.code === 'POLICY_BLOCKED') return true;
  const name = err && typeof err === 'object' && 'name' in err ? String((err as any).name) : '';
  const msg = err && typeof err === 'object' && 'message' in err ? String((err as any).message) : '';
  const lower = `${name} ${msg}`.toLowerCase();
  if (
    lower.includes('permissions policy') ||
    lower.includes('feature policy') ||
    lower.includes('disallowed by') ||
    name === 'SecurityError'
  ) {
    return true;
  }
  try {
    const pp = (document as any).permissionsPolicy || (document as any).featurePolicy;
    if (pp && typeof pp.allowsFeature === 'function' && pp.allowsFeature('display-capture') === false) {
      return true;
    }
  } catch {}
  return false;
}

export async function queryMediaPermission(
  kind: 'microphone' | 'camera'
): Promise<PermissionStateValue> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    return 'unsupported';
  }
  try {
    const status = await navigator.permissions.query({ name: kind as PermissionName });
    if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
      return status.state;
    }
    return 'prompt';
  } catch {
    return 'unsupported';
  }
}

export async function watchMediaPermission(
  kind: 'microphone' | 'camera',
  onChange: (state: PermissionStateValue) => void
): Promise<() => void> {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) {
    onChange('unsupported');
    return () => {};
  }
  let cancelled = false;
  let statusObj: PermissionStatus | null = null;
  const handleChange = () => {
    if (!cancelled && statusObj) {
      onChange(
        statusObj.state === 'granted' || statusObj.state === 'denied' || statusObj.state === 'prompt'
          ? statusObj.state
          : 'prompt'
      );
    }
  };
  try {
    statusObj = await navigator.permissions.query({ name: kind as PermissionName });
    if (!cancelled) handleChange();
    statusObj.addEventListener?.('change', handleChange);
  } catch {
    if (!cancelled) onChange('unsupported');
  }
  return () => {
    cancelled = true;
    try {
      statusObj?.removeEventListener?.('change', handleChange);
    } catch {}
  };
}

export function formatMediaErrorArabic(err: unknown, kind: MediaPermissionKind): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as any).name) : '';
  const msg = err && typeof err === 'object' && 'message' in err ? String((err as any).message) : '';
  const lower = `${name} ${msg}`.toLowerCase();

  if (kind === 'screen') {
    if (isDisplayCapturePolicyBlocked(err)) {
      return 'تم حظر مشاركة الشاشة بواسطة سياسة الإطار المضمّن (Permissions-Policy: display-capture).';
    }
    if (name === 'AbortError' || name === 'NotAllowedError') {
      return 'تم إلغاء مشاركة الشاشة أو لم يتم منح الإذن من المتصفح.';
    }
    if (name === 'NotSupportedError' || lower.includes('getdisplaymedia')) {
      return 'مشاركة الشاشة غير مدعومة في هذا المتصفح أو داخل السياق الحالي.';
    }
    return 'تعذر بدء مشاركة الشاشة. تأكد من اختيار شاشة أو نافذة صالحة.';
  }

  const label = kind === 'microphone' ? 'الميكروفون' : 'الكاميرا';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `تم رفض إذن ${label}. افتح إعدادات الموقع في المتصفح واسمح بالوصول إلى ${label} ثم أعد المحاولة.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `لم يتم العثور على جهاز ${label} متصل بهذا الجهاز.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `تعذر تشغيل ${label} لأنه قيد الاستخدام في تطبيق آخر أو غير مستجيب.`;
  }
  if (name === 'SecurityError') {
    return `يتطلب الوصول إلى ${label} اتصالاً آمناً (HTTPS) وتفعيل الإذن في المتصفح.`;
  }
  return `تعذر تشغيل ${label}. تحقق من توصيل الجهاز وأذونات المتصفح.`;
}

export async function requestMicrophoneStream(deviceId?: string): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new MediaRequestError('المتصفح الحالي لا يدعم الوصول إلى الميكروفون.', 'UNSUPPORTED');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: deviceId ? { deviceId: { exact: deviceId } } : true
    });
  } catch (err: any) {
    if (deviceId && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (fallbackErr) {
        throw new MediaRequestError(formatMediaErrorArabic(fallbackErr, 'microphone'));
      }
    }
    throw new MediaRequestError(formatMediaErrorArabic(err, 'microphone'));
  }
}

export async function requestCameraStream(deviceId?: string): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new MediaRequestError('المتصفح الحالي لا يدعم الوصول إلى الكاميرا.', 'UNSUPPORTED');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: deviceId ? { deviceId: { exact: deviceId } } : true
    });
  } catch (err: any) {
    if (deviceId && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
      try {
        return await navigator.mediaDevices.getUserMedia({ video: true });
      } catch (fallbackErr) {
        throw new MediaRequestError(formatMediaErrorArabic(fallbackErr, 'camera'));
      }
    }
    throw new MediaRequestError(formatMediaErrorArabic(err, 'camera'));
  }
}

export async function requestScreenShareStream(withAudio = false): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
    throw new MediaRequestError('المتصفح الحالي لا يدعم ميزة مشاركة الشاشة.', 'UNSUPPORTED');
  }
  try {
    const constraints: DisplayMediaStreamOptions = withAudio
      ? { video: true, audio: true }
      : { video: true };
    return await navigator.mediaDevices.getDisplayMedia(constraints);
  } catch (err: any) {
    // Retry without audio if browser/OS rejects display audio constraint
    if (
      withAudio &&
      (err?.name === 'NotSupportedError' || err?.name === 'OverconstrainedError' || err?.name === 'TypeError')
    ) {
      try {
        return await navigator.mediaDevices.getDisplayMedia({ video: true });
      } catch (retryErr) {
        if (isDisplayCapturePolicyBlocked(retryErr)) {
          throw new MediaRequestError(formatMediaErrorArabic(retryErr, 'screen'), 'POLICY_BLOCKED');
        }
        throw new MediaRequestError(formatMediaErrorArabic(retryErr, 'screen'), 'CANCELLED');
      }
    }
    if (isDisplayCapturePolicyBlocked(err)) {
      throw new MediaRequestError(formatMediaErrorArabic(err, 'screen'), 'POLICY_BLOCKED');
    }
    const name = err?.name || '';
    throw new MediaRequestError(
      formatMediaErrorArabic(err, 'screen'),
      name === 'AbortError' || name === 'NotAllowedError' ? 'CANCELLED' : 'DEVICE_ERROR'
    );
  }
}

export async function requestTabOrScreenRecordingStream(withAudio = true): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
    throw new MediaRequestError('المتصفح الحالي لا يدعم التقاط التبويب أو الشاشة.', 'UNSUPPORTED');
  }
  const preferredConstraints: any = {
    video: { displaySurface: 'browser' },
    audio: withAudio,
    preferCurrentTab: true,
    selfBrowserSurface: 'include',
    surfaceSwitching: 'include'
  };
  try {
    return await navigator.mediaDevices.getDisplayMedia(preferredConstraints);
  } catch (err: any) {
    if (
      err?.name === 'NotSupportedError' ||
      err?.name === 'OverconstrainedError' ||
      err?.name === 'TypeError'
    ) {
      try {
        return await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: withAudio,
          preferCurrentTab: true,
          selfBrowserSurface: 'include'
        } as any);
      } catch (audioFallbackErr: any) {
        if (withAudio) {
          try {
            return await navigator.mediaDevices.getDisplayMedia({
              video: true,
              preferCurrentTab: true,
              selfBrowserSurface: 'include'
            } as any);
          } catch (finalErr) {
            if (isDisplayCapturePolicyBlocked(finalErr)) {
              throw new MediaRequestError(formatMediaErrorArabic(finalErr, 'screen'), 'POLICY_BLOCKED');
            }
            const fname = (finalErr as any)?.name || '';
            throw new MediaRequestError(
              formatMediaErrorArabic(finalErr, 'screen'),
              fname === 'AbortError' || fname === 'NotAllowedError' ? 'CANCELLED' : 'DEVICE_ERROR'
            );
          }
        }
        if (isDisplayCapturePolicyBlocked(audioFallbackErr)) {
          throw new MediaRequestError(formatMediaErrorArabic(audioFallbackErr, 'screen'), 'POLICY_BLOCKED');
        }
        const aname = audioFallbackErr?.name || '';
        throw new MediaRequestError(
          formatMediaErrorArabic(audioFallbackErr, 'screen'),
          aname === 'AbortError' || aname === 'NotAllowedError' ? 'CANCELLED' : 'DEVICE_ERROR'
        );
      }
    }
    if (isDisplayCapturePolicyBlocked(err)) {
      throw new MediaRequestError(formatMediaErrorArabic(err, 'screen'), 'POLICY_BLOCKED');
    }
    const name = err?.name || '';
    throw new MediaRequestError(
      formatMediaErrorArabic(err, 'screen'),
      name === 'AbortError' || name === 'NotAllowedError' ? 'CANCELLED' : 'DEVICE_ERROR'
    );
  }
}

export interface ActiveRoomMediaState {
  audio: MediaStream | null;
  camera: MediaStream | null;
  screen: MediaStream | null;
}

let activeRoomStreams: ActiveRoomMediaState = {
  audio: null,
  camera: null,
  screen: null
};
const activeRoomListeners = new Set<(state: ActiveRoomMediaState) => void>();

export function setActiveRoomStreams(next: ActiveRoomMediaState): void {
  activeRoomStreams = {
    audio: next.audio || null,
    camera: next.camera || null,
    screen: next.screen || null
  };
  activeRoomListeners.forEach((fn) => {
    try {
      fn(activeRoomStreams);
    } catch {}
  });
}

export function getActiveRoomStreams(): ActiveRoomMediaState {
  return activeRoomStreams;
}

export function subscribeActiveRoomStreams(fn: (state: ActiveRoomMediaState) => void): () => void {
  activeRoomListeners.add(fn);
  return () => {
    activeRoomListeners.delete(fn);
  };
}

export function captureCanvasFallbackStream(fps = 24): MediaStream | null {
  const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>('#excal-root canvas'));
  const target = canvases.find((c) => c.width > 0 && c.height > 0 && typeof c.captureStream === 'function');
  if (!target) return null;
  try {
    return target.captureStream(fps);
  } catch {
    return null;
  }
}
