import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Hand, Heart, HelpCircle, Lightbulb, PartyPopper, Star, ThumbsUp, Trophy } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { levelTitle, localTitles, normalizeTitles } from '../lib/gamification.js';

export interface PointsState {
  sessionPoints: number;
  totalPoints: number;
  enabled: boolean;
  correct: number;
  participation: number;
  levelTitles: string[];
}

export function levelFor(total: number): { level: number; progress: number; nextAt: number } {
  const t = Math.max(0, total);
  const level = Math.floor(Math.sqrt(t / 100)) + 1;
  const curAt = 100 * (level - 1) * (level - 1);
  const nextAt = 100 * level * level;
  return { level, progress: Math.min(100, Math.round(((t - curAt) / Math.max(1, nextAt - curAt)) * 100)), nextAt };
}

export function usePoints(sessionId: string | null): PointsState | null {
  const [state, setState] = useState<PointsState | null>(null);
  const load = useCallback(async () => {
    if (!supabase || !sessionId) return;
    const { data, error } = await supabase.rpc('get_my_points', { p_session_id: sessionId });
    if (error || !data) return;
    const d = data as Record<string, unknown>;
    setState({
      sessionPoints: Number(d.session_points ?? 0),
      totalPoints: Number(d.total_points ?? 0),
      enabled: d.points_enabled !== false,
      correct: Number(d.points_correct ?? 10),
      participation: Number(d.points_participation ?? 2),
      levelTitles: normalizeTitles(d.level_titles ?? localTitles())
    });
  }, [sessionId]);
  useEffect(() => {
    void load();
    if (!supabase || !sessionId) return;
    const ch = supabase
      .channel(`points-${sessionId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'session_points', filter: `session_id=eq.${sessionId}` }, () => void load())
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sessions', filter: `id=eq.${sessionId}` }, () => void load())
      .subscribe();
    const id = window.setInterval(() => void load(), 8000);
    const onLocal = () => void load();
    window.addEventListener('nb-points-refresh', onLocal);
    return () => { window.clearInterval(id); window.removeEventListener('nb-points-refresh', onLocal); void supabase?.removeChannel(ch); };
  }, [load, sessionId]);
  return state;
}

/**
 * Student level/title/progress/points frame, docked in the empty space at
 * the right end of the top bar. The top bar is built imperatively
 * (buildMainBar) and rebuilt on role/permission changes, so the frame
 * portals into its #nb-points-slot and re-attaches on 'nb-main-bar-built'
 * (plus a slow poll as a safety net for the very first mount).
 */
export const StudentPointsBar: React.FC<{ sessionId: string }> = ({ sessionId }) => {
  const pts = usePoints(sessionId);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const find = () =>
      setSlot((prev) => {
        const next = document.getElementById('nb-points-slot');
        return next === prev ? prev : next;
      });
    find();
    window.addEventListener('nb-main-bar-built', find);
    const id = window.setInterval(find, 1000);
    return () => {
      window.removeEventListener('nb-main-bar-built', find);
      window.clearInterval(id);
    };
  }, []);
  if (!pts || !pts.enabled || !slot) return null;
  const { level, progress, nextAt } = levelFor(pts.totalPoints);
  const title = levelTitle(level, pts.levelTitles);
  return createPortal(
    <div
      dir="rtl"
      className="nb-student-points"
      role="status"
      aria-label={`مستوى ${level} ${title}، نقاط الحصة ${pts.sessionPoints}، الإجمالي ${pts.totalPoints}`}
      title={`مستوى ${level} · ${title} — التالي عند ${nextAt} نقطة · الحصة: ${pts.sessionPoints} · الإجمالي: ${pts.totalPoints}`}
    >
      <span className="nb-sp-level">
        <Trophy className="h-4 w-4 shrink-0" />
        <span className="whitespace-nowrap">مستوى {level}</span>
        <span className="nb-sp-title">· {title}</span>
      </span>
      <span className="nb-sp-progress" aria-hidden="true">
        <span style={{ width: `${progress}%` }} />
      </span>
      <span className="nb-sp-session">
        <Star className="h-3.5 w-3.5 shrink-0 text-[#FBBF24]" />
        <span className="nb-sp-label">الحصة:</span>
        {pts.sessionPoints}
      </span>
      <span className="nb-sp-total">
        <span className="nb-sp-label">الإجمالي:</span>
        {pts.totalPoints}
      </span>
    </div>,
    slot
  );
};

const REACTIONS: Array<{ id: string; label: string; icon: React.ReactNode }> = [
  { id: 'hand', label: 'رفع يد', icon: <Hand className="h-5 w-5" /> },
  { id: 'applause', label: 'تصفيق', icon: <PartyPopper className="h-5 w-5" /> },
  { id: 'likes', label: 'إعجاب', icon: <ThumbsUp className="h-5 w-5" /> },
  { id: 'hearts', label: 'حب', icon: <Heart className="h-5 w-5" /> },
  { id: 'understood', label: 'فهمت', icon: <Lightbulb className="h-5 w-5" /> },
  { id: 'confused', label: 'مش فاهم', icon: <HelpCircle className="h-5 w-5" /> },
  { id: 'question', label: 'سؤال', icon: <span className="text-base font-black leading-none">؟</span> }
];

export const StudentReactionBar: React.FC = () => (
  <div dir="rtl" className="fixed bottom-3 left-1/2 z-[54] flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-2xl border border-white/12 bg-[#0A1226]/95 p-1.5 shadow-lg backdrop-blur">
    {REACTIONS.map((r) => (
      <button key={r.id} type="button" aria-label={r.label} title={r.label}
        onClick={() => window.dispatchEvent(new CustomEvent('nb-student-reaction', { detail: r.id }))}
        className="flex min-h-[48px] min-w-[52px] flex-col items-center justify-center gap-0.5 rounded-xl px-2 text-[11px] font-bold text-[#F4F7FF] transition hover:bg-white/10 active:scale-95 cursor-pointer">
        {r.icon}<span>{r.label}</span>
      </button>
    ))}
  </div>
);
