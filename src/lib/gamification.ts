import { supabase } from './supabase.js';

export const DEFAULT_LEVEL_TITLES = [
  'شرارة البداية','مستكشف الحركة','فارس القوى','حارس الطاقة',
  'صياد الموجات','مهندس الدوائر','راكب الضوء','سيد الزخم',
  'بطل الجاذبية','أسطورة الكم','نجم المجرة','سيجما الأعظم Σ'
];

export type AutoEventId = 'drawing'|'poll_correct'|'poll_participation'|'reaction'|'raise_hand'|'chat'|'voice'|'attendance'|'stay_end';
export interface AutoEventCfg { enabled: boolean; points: number }
export interface GamificationConfig {
  enabled: boolean;
  manualOnly: boolean;
  events: Record<AutoEventId, AutoEventCfg>;
}
export const AUTO_EVENTS: Array<{id:AutoEventId;label:string;hint:string;cooldown:string}> = [
  {id:'drawing',label:'الرسم على السبورة',hint:'كل دفعة رسم حقيقية',cooldown:'كل دقيقتين · حد 20 مرة'},
  {id:'poll_correct',label:'إجابة صح في الاستطلاع',hint:'مرة واحدة لكل استطلاع',cooldown:'مرة لكل استطلاع'},
  {id:'poll_participation',label:'المشاركة في الاستطلاع',hint:'أي إجابة، حتى لو غلط',cooldown:'مرة لكل استطلاع'},
  {id:'reaction',label:'التفاعلات',hint:'تصفيق، حب، فهمت، مش فاهم، سؤال…',cooldown:'كل دقيقة · حد 30 مرة'},
  {id:'raise_hand',label:'رفع اليد',hint:'عند رفع اليد فعلًا',cooldown:'كل دقيقتين · حد 10 مرات'},
  {id:'chat',label:'رسائل الشات',hint:'رسالة مرسلة في شات الحصة',cooldown:'كل دقيقة · حد 30 مرة'},
  {id:'voice',label:'المشاركة بالصوت',hint:'كلام فعلي بالمايك، مش فتحه بس',cooldown:'كل 3 دقايق · حد 10 مرات'},
  {id:'attendance',label:'الحضور والدخول',hint:'أول ما الطالب يتقبل في الحصة',cooldown:'مرة واحدة في الحصة'},
  {id:'stay_end',label:'البقاء لآخر الحصة',hint:'موجود وقت إنهاء المعلم للحصة',cooldown:'مرة واحدة في الحصة'},
];
export const DEFAULT_GAMIFICATION: GamificationConfig = {
  enabled: true, manualOnly: false,
  events: {
    drawing:{enabled:true,points:2}, poll_correct:{enabled:true,points:10},
    poll_participation:{enabled:true,points:3}, reaction:{enabled:true,points:1},
    raise_hand:{enabled:true,points:2}, chat:{enabled:true,points:1},
    voice:{enabled:true,points:3}, attendance:{enabled:true,points:5},
    stay_end:{enabled:true,points:10},
  }
};

export function normalizeTitles(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : [];
  return DEFAULT_LEVEL_TITLES.map((d,i)=>{
    const v = typeof arr[i]==='string' ? arr[i].trim().slice(0,60) : '';
    return v || d;
  });
}
export function normalizeConfig(raw: any): GamificationConfig {
  const out: GamificationConfig = JSON.parse(JSON.stringify(DEFAULT_GAMIFICATION));
  if (!raw || typeof raw!=='object') return out;
  out.enabled = raw.enabled !== false;
  out.manualOnly = raw.manualOnly === true || raw.manual_only === true;
  const ev = raw.events || {};
  (Object.keys(out.events) as AutoEventId[]).forEach(id=>{
    const e = ev[id]; if (!e) return;
    out.events[id].enabled = e.enabled !== false;
    const p = Number(e.points);
    if (Number.isFinite(p)) out.events[id].points = Math.min(1000, Math.max(0, Math.round(p)));
  });
  return out;
}
export function levelTitle(level:number, titles?:string[]|null): string {
  const t = normalizeTitles(titles);
  return t[Math.min(Math.max(level,1), t.length)-1];
}
const LS_TITLES='nb-level-titles', LS_CFG='nb-gamification-config';
export function localTitles(): string[] {
  try { return normalizeTitles(JSON.parse(localStorage.getItem(LS_TITLES)||'null')); } catch { return [...DEFAULT_LEVEL_TITLES]; }
}
export function localConfig(): GamificationConfig {
  try { return normalizeConfig(JSON.parse(localStorage.getItem(LS_CFG)||'null')); } catch { return normalizeConfig(null); }
}
export function saveLocalGamification(titles:string[], cfg:GamificationConfig){
  try{ localStorage.setItem(LS_TITLES,JSON.stringify(normalizeTitles(titles))); localStorage.setItem(LS_CFG,JSON.stringify(normalizeConfig(cfg))); }catch{}
}
/** Fire-and-forget auto award; server enforces toggle/cooldown/caps. */
export function awardAuto(sessionId:string|null|undefined, event:AutoEventId){
  if(!supabase||!sessionId) return;
  void supabase.rpc('award_auto_points',{p_session_id:sessionId,p_event:event})
    .then(()=>window.dispatchEvent(new Event('nb-points-refresh')),()=>{});
}
