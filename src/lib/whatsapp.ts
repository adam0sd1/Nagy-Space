export function normalizeWhatsApp(phone: string): string {
  if (!phone) return '';
  // Convert Arabic-Indic / Eastern Arabic numerals to ASCII digits before stripping non-digits
  const ascii = phone.replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
    if (code >= 0x06f0 && code <= 0x06f9) return String(code - 0x06f0);
    return ch;
  });

  let digits = ascii.replace(/\D+/g, '');
  if (!digits) return '';

  // Remove international 00 prefix (e.g. 002010... or 009665...)
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }

  // Egyptian mobile numbers: 010 / 011 / 012 / 015 (11 digits) -> 201...
  if (/^01[0125]\d{8}$/.test(digits)) {
    digits = `2${digits}`;
  }

  return digits;
}

export function isValidWhatsAppPhone(phone: string): boolean {
  const norm = normalizeWhatsApp(phone);
  return norm.length >= 10 && norm.length <= 15;
}

export function buildTeacherWhatsAppMessage(args: {
  teacherName: string;
  studentName: string;
  studentEmail: string;
  groupName: string;
  dashboardUrl?: string;
}): string {
  const teacher = (args.teacherName || 'المعلم').trim();
  const student = (args.studentName || 'طالب جديد').trim();
  const email = (args.studentEmail || '').trim();
  const group = (args.groupName || 'المجموعة').trim();
  const url =
    args.dashboardUrl ||
    `${window.location.origin}${window.location.pathname}#/teacher?tab=requests`;

  return (
    `السلام عليكم أستاذ ${teacher}، قمت بإنشاء حساب طالب على منصة Nagy Space ` +
    `وأرجو مراجعة وقبول طلبي للانضمام إلى مجموعة ${group}. ` +
    `اسمي: ${student}${email ? ` - البريد: ${email}` : ''}. ` +
    `رابط لوحة الطلبات: ${url}`
  );
}

export function buildWhatsAppUrl(phone: string | null | undefined, message: string): string {
  const norm = normalizeWhatsApp(phone || '');
  if (!norm || norm.length < 10 || norm.length > 15) return '';
  return `https://wa.me/${norm}?text=${encodeURIComponent(message)}`;
}

/** Ready message to the platform admin (teacher pending review / private student). */
export function buildAdminWhatsAppMessage(args: {
  adminName?: string | null;
  senderName: string;
  senderEmail: string;
  senderRole: 'teacher' | 'student';
}): string {
  const admin = (args.adminName || 'إدارة Nagy Space').trim();
  const sender = (args.senderName || 'مستخدم جديد').trim();
  const email = (args.senderEmail || '').trim();
  const roleText = args.senderRole === 'teacher' ? 'حساب معلم' : 'حساب طالب برايفت';
  const url = `${window.location.origin}${window.location.pathname}#/admin`;
  return (
    `السلام عليكم ${admin}، قمت بإنشاء ${roleText} على منصة Nagy Space ` +
    `وحسابي في انتظار المراجعة، وأرجو مراجعة وقبول طلبي. ` +
    `اسمي: ${sender}${email ? ` - البريد: ${email}` : ''}. ` +
    `رابط لوحة الإدارة: ${url}`
  );
}
