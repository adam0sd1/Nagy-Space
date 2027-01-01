import React, { useCallback, useEffect, useState } from 'react';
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

export const StudentPointsBar: React.FC<{ sessionId: string }> = ({ sessionId }) => {
  const pts = usePoints(sessionId);
  if (!pts || !pts.enabled) return null;
  const { level, progress, nextAt } = levelFor(pts.totalPoints);
  return (
    <div dir="rtl" className="pointer-events-none fixed left-1/2 top-[104px] sm:top-[112px] z-[54] flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-2.5 rounded-2xl border border-[#FBBF24]/40 bg-[#0A1226]/95 px-3.5 py-1.5 text-xs font-bold text-[#F4F7FF] shadow-lg backdrop-blur">
      <span className="flex items-center gap-1 text-[#FBBF24]"><Trophy className="h-4 w-4" /> مستوى {level} · {levelTitle(level, pts.levelTitles)}</span>
      <span className="hidden h-2 w-24 overflow-hidden rounded-full bg-white/10 sm:block" title={`التالي عند ${nextAt} نقطة`}>
        <span className="block h-full rounded-full bg-[#FBBF24] transition-all" style={{ width: `${progress}%` }} />
      </span>
      <span className="flex items-center gap-1"><Star className="h-3.5 w-3.5 text-[#FBBF24]" /> الحصة: {pts.sessionPoints}</span>
      <span className="text-[#A8B6D8]">الإجمالي: {pts.totalPoints}</span>
    </div>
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
