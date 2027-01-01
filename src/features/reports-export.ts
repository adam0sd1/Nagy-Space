import { esc, toast } from '../core/dom';
import type { AttendanceReportRow, ReportSummary } from '../types/classroom';
import { attendanceStateLabel, participantAttendanceState } from '../lib/classroom-helpers';

export interface ReportExportMeta {
  title: string;
  filterLabel: string;
  generatedAt: string;
}

function downloadTextFile(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function fileDateStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function formatArDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('ar-EG', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return iso;
  }
}

export function participantStatusLabel(status: string): string {
  if (status === 'admitted') return 'حاضر';
  if (status === 'waiting') return 'في الانتظار';
  if (status === 'rejected') return 'مرفوض';
  if (status === 'kicked') return 'مُبعد';
  return status;
}

/** Waiting after the session ended = لم يدخل, not في الانتظار. */
export function reportAttendanceLabel(r: AttendanceReportRow): string {
  return attendanceStateLabel(participantAttendanceState(r.participantStatus, r.sessionStatus));
}
/** Actual entry (admitted_at) for entered students; request time otherwise. */
export function reportEntryText(r: AttendanceReportRow): string {
  if (r.participantStatus === 'admitted' || r.participantStatus === 'kicked') {
    return formatArDateTime(r.admittedAt || r.joinedAt);
  }
  return `طلب الدخول ${formatArDateTime(r.joinedAt)} (لم يدخل)`;
}
export function reportExitText(r: AttendanceReportRow): string {
  if (r.participantStatus !== 'admitted' && r.participantStatus !== 'kicked') return '—';
  return r.leftAt ? formatArDateTime(r.leftAt) : 'حتى نهاية الحصة';
}

function csvCell(val: unknown): string {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function exportReportCsv(rows: AttendanceReportRow[], meta: ReportExportMeta): void {
  if (!rows.length) {
    toast('لا توجد بيانات لتصديرها في التقرير الحالي', 'err');
    return;
  }
  const headers = [
    'اسم الطالب',
    'البريد الإلكتروني',
    'الحصة',
    'المجموعة',
    'الحالة',
    'وقت الدخول',
    'وقت الخروج',
    'مدة الحضور (دقيقة)',
    'رفع اليد',
    'الرسائل',
    'نشاط الميكروفون',
    'عناصر الرسم',
    'إجابات الاختبارات',
    'إجمالي الاختبارات',
    'تفاصيل نتائج الاختبارات'
  ];

  const lines = [
    headers.map(csvCell).join(','),
    ...rows.map((r) =>
      [
        r.studentName,
        r.studentEmail,
        r.sessionTitle,
        r.groupName,
        reportAttendanceLabel(r),
        reportEntryText(r),
        reportExitText(r),
        r.durationMinutes,
        r.handRaises,
        r.messagesCount,
        r.micCount,
        r.drawCount,
        r.pollAnswersCount,
        r.totalPollsInSession,
        r.pollSummaryText
      ]
        .map(csvCell)
        .join(',')
    )
  ];

  // UTF-8 BOM (\uFEFF) ensures Excel opens Arabic RTL columns cleanly without mojibake
  const csvWithBom = '\uFEFF' + lines.join('\r\n');
  const safeBase = meta.title.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'nagy-space-report';
  downloadTextFile(csvWithBom, `${safeBase}-${fileDateStamp()}.csv`, 'text/csv;charset=utf-8;');
  toast('تم تصدير التقرير بصيغة CSV بنجاح', 'ok');
}

function mdCell(val: unknown): string {
  return String(val ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

export function buildReportMarkdown(
  rows: AttendanceReportRow[],
  summary: ReportSummary,
  meta: ReportExportMeta
): string {
  const lines: string[] = [
    `# ${meta.title}`,
    '',
    `- **نطاق التصفية:** ${meta.filterLabel}`,
    `- **تاريخ الإنشاء:** ${meta.generatedAt}`,
    `- **إجمالي الحصص:** ${summary.totalSessions} · **سجلات الحضور:** ${summary.totalRecords} · **متوسط الحضور:** ${summary.avgDurationMinutes} دقيقة · **إجمالي التفاعلات:** ${summary.totalInteractions} · **إجابات الاختبارات:** ${summary.totalPollAnswers}`,
    '',
    '| الطالب | الحصة | المجموعة | الدخول | الخروج | المدة (د) | رفع اليد | الرسائل | الميكروفون | الرسم | الاختبارات السريعة |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |'
  ];

  for (const r of rows) {
    lines.push(
      `| ${mdCell(r.studentName)} | ${mdCell(r.sessionTitle)} | ${mdCell(r.groupName)} | ${mdCell(
        reportEntryText(r)
      )} | ${mdCell(reportExitText(r))} | ${r.durationMinutes} | ${
        r.handRaises
      } | ${r.messagesCount} | ${r.micCount} | ${r.drawCount} | ${mdCell(r.pollSummaryText)} |`
    );
  }
  return lines.join('\n');
}

export async function copyReportMarkdown(
  rows: AttendanceReportRow[],
  summary: ReportSummary,
  meta: ReportExportMeta
): Promise<string | null> {
  if (!rows.length) {
    toast('لا توجد بيانات لنسخها في التقرير الحالي', 'err');
    return null;
  }
  const md = buildReportMarkdown(rows, summary, meta);
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(md);
      copied = true;
    }
  } catch {}
  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = md;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand('copy');
      ta.remove();
    } catch {}
  }
  if (copied) {
    toast('تم نسخ التقرير كجدول Markdown إلى الحافظة', 'ok');
  } else {
    downloadTextFile(md, `report-${fileDateStamp()}.md`, 'text/markdown;charset=utf-8;');
    toast('تم تنزيل التقرير بصيغة Markdown', 'ok');
  }
  return md;
}

export function printReportPdf(
  rows: AttendanceReportRow[],
  summary: ReportSummary,
  meta: ReportExportMeta
): void {
  if (!rows.length) {
    toast('لا توجد بيانات لطباعتها في التقرير الحالي', 'err');
    return;
  }

  document.getElementById('nb-print-sheet')?.remove();
  document.getElementById('nb-print-style')?.remove();

  const style = document.createElement('style');
  style.id = 'nb-print-style';
  style.textContent = `
    #nb-print-sheet { display: none; }
    @media print {
      @page { size: A4 landscape; margin: 12mm; }
      html, body { background: #ffffff !important; color: #0f172a !important; }
      body > *:not(#nb-print-sheet) { display: none !important; }
      #nb-print-sheet {
        display: block !important;
        direction: rtl;
        font-family: 'Cairo', 'Tajawal', sans-serif;
        color: #0f172a;
        background: #ffffff;
        padding: 0;
        width: 100%;
      }
      #nb-print-sheet h1 { font-size: 20px; margin: 0 0 6px; color: #0f172a; }
      #nb-print-sheet .nb-pm { font-size: 12px; color: #475569; margin-bottom: 14px; }
      #nb-print-sheet .nb-pkpis {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 10px;
        margin-bottom: 16px;
      }
      #nb-print-sheet .nb-pkpi {
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        padding: 8px 12px;
        background: #f8fafc;
      }
      #nb-print-sheet .nb-pkpi small { display: block; font-size: 11px; color: #475569; }
      #nb-print-sheet .nb-pkpi strong { font-size: 15px; font-variant-numeric: tabular-nums; color: #0f172a; }
      #nb-print-sheet table {
        width: 100%;
        border-collapse: collapse;
        font-size: 11px;
        font-variant-numeric: tabular-nums;
      }
      #nb-print-sheet th, #nb-print-sheet td {
        border: 1px solid #cbd5e1;
        padding: 6px 8px;
        text-align: right;
        vertical-align: top;
      }
      #nb-print-sheet th { background: #f1f5f9; font-weight: 700; }
      #nb-print-sheet tr:nth-child(even) td { background: #f8fafc; }
    }
  `;

  const sheet = document.createElement('div');
  sheet.id = 'nb-print-sheet';
  const rateText = typeof summary.attendanceRatePct === 'number' ? `${summary.attendanceRatePct}%` : `${summary.totalRecords} سجل`;
  const quizText = typeof summary.quizAccuracyPct === 'number' ? `${summary.quizAccuracyPct}%` : `${summary.totalPollAnswers} إجابة`;
  sheet.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #2563eb;padding-bottom:8px;margin-bottom:12px;">
      <div>
        <h1>${esc(meta.title)}</h1>
        <div class="nb-pm" style="margin-bottom:0;">النطاق: ${esc(meta.filterLabel)} · تاريخ التصدير: ${esc(meta.generatedAt)}</div>
      </div>
      <div style="font-size:12px;font-weight:700;color:#1e40af;">Nagy Space Analytics</div>
    </div>
    <div class="nb-pkpis">
      <div class="nb-pkpi"><small>الحصص المشمولة</small><strong>${summary.totalSessions}</strong></div>
      <div class="nb-pkpi"><small>نسبة / سجلات الحضور</small><strong>${esc(rateText)}</strong></div>
      <div class="nb-pkpi"><small>متوسط مدة الحضور</small><strong>${summary.avgDurationMinutes} دقيقة</strong></div>
      <div class="nb-pkpi"><small>إجمالي التفاعلات</small><strong>${summary.totalInteractions}</strong></div>
      <div class="nb-pkpi"><small>الاختبارات السريعة</small><strong>${esc(quizText)}</strong></div>
    </div>
    <table>
      <thead>
        <tr>
          <th>الطالب</th>
          <th>الحصة</th>
          <th>المجموعة</th>
          <th>الدخول</th>
          <th>الخروج</th>
          <th>المدة</th>
          <th>رفع اليد</th>
          <th>الرسائل</th>
          <th>الميكروفون</th>
          <th>الرسم</th>
          <th>الاختبارات</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (r) => `
          <tr>
            <td><strong>${esc(r.studentName)}</strong><br><span style="color:#64748b;font-size:10px">${esc(r.studentEmail)}</span></td>
            <td>${esc(r.sessionTitle)}</td>
            <td>${esc(r.groupName)}</td>
            <td>${esc(reportEntryText(r))}</td>
            <td>${esc(reportExitText(r))}</td>
            <td>${r.durationMinutes} د</td>
            <td>${r.handRaises}</td>
            <td>${r.messagesCount}</td>
            <td>${r.micCount}</td>
            <td>${r.drawCount}</td>
            <td>${esc(r.pollSummaryText)}</td>
          </tr>
        `
          )
          .join('')}
      </tbody>
    </table>
  `;

  document.head.appendChild(style);
  document.body.appendChild(sheet);

  const cleanup = () => {
    sheet.remove();
    style.remove();
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  setTimeout(cleanup, 60_000);
  setTimeout(() => window.print(), 60);
}
