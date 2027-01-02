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
}

/**
 * Ready-made WhatsApp message to the teacher after a student finishes signup
 * (email or Google) with a group code, to speed up approval.
 * Message first, then copy button, then send button.
 */
export const TeacherWhatsAppMessage: React.FC<TeacherWhatsAppMessageProps> = ({
  teacherName,
  teacherWhatsApp,
  studentName,
  studentEmail,
  groupName
}) => {
  const message = buildTeacherWhatsAppMessage({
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
        <span>سرّع قبولك: ابعت الرسالة دي للمستر على واتساب</span>
      </div>
      <p className="text-sm leading-relaxed text-[#C9D6F5]">
        {whatsappUrl
          ? 'دي رسالة جاهزة باسمك ومجموعتك. انسخها أو ابعتها للمستر على طول عشان يوافق على طلبك بسرعة.'
          : 'المستر لسه مضافش رقم واتساب. انسخ الرسالة الجاهزة وابعتها له بأي طريقة توصله.'}
      </p>

      <div className="rounded-xl border border-white/[0.07] bg-[#050A18] p-3.5 text-sm leading-relaxed text-[#A8B6D8]">
        {message}
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={() => void copyToClipboard(message, 'اتنسخت الرسالة، ابعتها للمستر')}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/15 bg-[#101B36] px-4 text-sm font-semibold text-[#F4F7FF] cursor-pointer"
        >
          <Copy className="h-4 w-4 text-[#a3e635]" />
          <span>نسخ الرسالة</span>
        </button>
        {whatsappUrl && (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#25D366] px-4 text-sm font-bold text-[#062413] hover:brightness-105 no-underline"
          >
            <MessageCircle className="h-4 w-4" />
            <span>إرسال الرسالة</span>
          </a>
        )}
      </div>
    </div>
  );
};
