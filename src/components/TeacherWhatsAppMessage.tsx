import React from 'react';
import { Copy, MessageCircle } from 'lucide-react';
import { copyToClipboard } from '../lib/classroom-helpers';
import { buildTeacherWhatsAppMessage, buildWhatsAppUrl } from '../lib/whatsapp';

interface TeacherWhatsAppMessageProps {
  teacherName: string;
  teacherWhatsApp?: string | null;
  studentName: string;
  studentEmail: string;
  groupName: string;
  /** Override the ready-made message (e.g. message to the platform admin). */
  message?: string;
  /** Who receives it, for the copy: 'المستر' (default) or 'الإدارة'. */
  recipientLabel?: string;
}

/**
 * Ready-made WhatsApp message while an account/request is pending review,
 * to speed up approval. Always: the message, then «نسخ الرسالة», then
 * «إرسال الرسالة» — a wa.me/<number>?text=… link that opens the WhatsApp
 * app (or WhatsApp Web) with the message prefilled, one tap to send.
 * If the recipient has no WhatsApp number on file, the send button stays
 * visible but disabled and the copy button still works.
 */
export const TeacherWhatsAppMessage: React.FC<TeacherWhatsAppMessageProps> = ({
  teacherName,
  teacherWhatsApp,
  studentName,
  studentEmail,
  groupName,
  message: messageOverride,
  recipientLabel = 'المستر'
}) => {
  const message =
    messageOverride ||
    buildTeacherWhatsAppMessage({
      teacherName,
      studentName,
      studentEmail,
      groupName
    });
  const whatsappUrl = buildWhatsAppUrl(teacherWhatsApp, message);

  return (
    <div className="rounded-2xl border border-[#34D399]/30 bg-[#34D399]/[0.08] p-4 space-y-3">
      <div className="flex items-center gap-2 text-sm font-bold text-[#34D399]">
        <MessageCircle className="h-4 w-4" />
        <span>سرّع قبولك: ابعت الرسالة دي لـ{recipientLabel} على واتساب</span>
      </div>
      <p className="text-sm leading-relaxed text-[#C9D6F5]">
        {whatsappUrl
          ? `حسابك في انتظار المراجعة. دي رسالة جاهزة ببياناتك: انسخها، أو دوس «إرسال الرسالة» وهيتفتح واتساب ${recipientLabel} والرسالة مكتوبة جاهزة، دوس إرسال بس.`
          : `${recipientLabel} لسه مضافش رقم واتساب على المنصة، فزر الإرسال مش متاح دلوقتي. انسخ الرسالة الجاهزة وابعتها له بأي طريقة توصله.`}
      </p>

      <div className="whitespace-pre-line rounded-xl border border-white/[0.07] bg-[#050A18] p-3.5 text-sm leading-relaxed text-[#A8B6D8]">
        {message}
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void copyToClipboard(message, `اتنسخت الرسالة، ابعتها لـ${recipientLabel}`)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-[#101B36] px-4 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
        >
          <Copy className="h-4 w-4 text-[#a3e635]" />
          <span>نسخ الرسالة</span>
        </button>
        {whatsappUrl ? (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`إرسال الرسالة إلى ${recipientLabel} على واتساب`}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#25D366] px-4 text-sm font-bold text-[#062413] hover:brightness-105 no-underline"
          >
            <MessageCircle className="h-4 w-4" />
            <span>إرسال الرسالة</span>
          </a>
        ) : (
          <button
            type="button"
            disabled
            title={`${recipientLabel} لسه مضافش رقم واتساب`}
            className="inline-flex min-h-[44px] cursor-not-allowed items-center gap-2 rounded-xl bg-[#25D366]/30 px-4 text-sm font-bold text-[#062413]/60"
          >
            <MessageCircle className="h-4 w-4" />
            <span>إرسال الرسالة</span>
          </button>
        )}
      </div>
    </div>
  );
};
