import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Hand, MessageSquare, Mic, OctagonX, Play, Sparkles } from 'lucide-react';
import { toast } from '../core/dom';
import { callGeminiAssist, gatherBoardContext } from '../features/ai-studio';
import { createMdBlock } from '../features/md-studio';
import { triggerReactionBurst } from '../features/classroom-reactions';
import { supabase } from '../lib/supabase.js';
import type { MediaAdapter } from '../media/MediaAdapter';
import type { SessionRow } from '../types/classroom';

/**
 * AI Agent participant (student / assistant / teacher) hosted by the session
 * teacher's browser. Clearly badged AI everywhere. Voice = Gemini TTS
 * (Egyptian Arabic, key rotation server-side) published as a virtual mic
 * track through the media adapter (Daily custom track / P2P extra sender),
 * with local playback fallback on the host.
 */

export type AiAgentRole = 'student' | 'assistant' | 'teacher';
export type AiStudentPreset = 'excellent' | 'average' | 'shy';

export interface AiAgentPermissions {
  voice: boolean; chat: boolean; poll: boolean; raiseHand: boolean;
  reactions: boolean; draw: boolean; createPoll: boolean; auto: boolean; listenChat: boolean;
}

export interface AiAgentRow {
  id: string; session_id: string; teacher_id: string; name: string;
  role: AiAgentRole; preset: string | null; personality: string | null;
  voice_name: string | null; permissions: Partial<AiAgentPermissions>;
  status: 'active' | 'stopped'; hand_raised?: boolean; speaking?: boolean;
  created_at: string; stopped_at?: string | null; localOnly?: boolean;
}

interface AgentEventRow {
  id: string; agent_id: string; session_id: string; event_type: string;
  content: string | null; meta: Record<string, any>; created_at: string;
}

const PRESETS: Array<{ id: AiStudentPreset; label: string; desc: string; persona: string; delayMs: number }> = [
  { id: 'excellent', label: 'متفوق', desc: 'يجاوب بسرعة ودقة ويحب التحدي', delayMs: 4000,
    persona: 'طالب متفوق واثق، يجاوب بسرعة ودقة، يربط القوانين ببعضها، ويطلب أسئلة أصعب أحيانًا.' },
  { id: 'average', label: 'متوسط', desc: 'بيحاول وممكن يغلط ويسأل', delayMs: 9000,
    persona: 'طالب متوسط مجتهد، بيحاول يجاوب وممكن يغلط في خطوة، ويسأل لما يتلخبط، وبيفرح لما يفهم.' },
  { id: 'shy', label: 'خجول / مشاغب خفيف', desc: 'هادي، يشارك قليل وبهزار خفيف', delayMs: 15000,
    persona: 'طالب خجول شوية ومشاغب خفيف بروح حلوة، يشارك بجمل قصيرة وهزار خفيف محترم، ويرفع إيده قبل ما يتكلم غالبًا.' },
];

const ROLE_LABEL: Record<AiAgentRole, string> = { student: 'طالب', assistant: 'مساعد معلم', teacher: 'معلم' };
const DEFAULT_NAME: Record<AiAgentRole, string> = { student: 'يوسف', assistant: 'مساعد سيجما Σ', teacher: 'أستاذ سيجما Σ' };
const VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Leda', 'Orus', 'Zephyr'];
const PERM_LABELS: Array<{ key: keyof AiAgentPermissions; label: string }> = [
  { key: 'voice', label: 'يتكلم صوت' }, { key: 'chat', label: 'يكتب في الشات' },
  { key: 'poll', label: 'يجاوب الاستطلاعات' }, { key: 'raiseHand', label: 'يرفع إيده' },
  { key: 'reactions', label: 'يعمل تفاعلات' }, { key: 'draw', label: 'يكتب/يرسم على السبورة' },
  { key: 'createPoll', label: 'يعمل استطلاعات' }, { key: 'listenChat', label: 'يسمع الشات والصوت ويرد' },
  { key: 'auto', label: 'يشارك تلقائيًا' },
];

function defaultPerms(role: AiAgentRole): AiAgentPermissions {
  return {
    voice: true, chat: true, poll: role === 'student', raiseHand: role === 'student',
    reactions: true, draw: role !== 'student', createPoll: role !== 'student',
    auto: true, listenChat: true,
  };
}
function normPerms(role: AiAgentRole, raw?: Partial<AiAgentPermissions> | null): AiAgentPermissions {
  return { ...defaultPerms(role), ...(raw || {}) };
}
const uid = () => (crypto?.randomUUID ? crypto.randomUUID() : `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

interface Props {
  session: SessionRow;
  userId: string;
  userName: string;
  isTeacher: boolean;
  mediaAdapter: MediaAdapter | null;
}

export const AiAgentPanel: React.FC<Props> = ({ session, userId, userName, isTeacher, mediaAdapter }) => {
  const [agents, setAgents] = useState<AiAgentRow[]>([]);
  const [events, setEvents] = useState<AgentEventRow[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [role, setRole] = useState<AiAgentRole>('student');
  const [preset, setPreset] = useState<AiStudentPreset>('average');
  const [name, setName] = useState(DEFAULT_NAME.student);
  const [personality, setPersonality] = useState('');
  const [voiceName, setVoiceName] = useState('Kore');
  const [perms, setPerms] = useState<AiAgentPermissions>(() => defaultPerms('student'));
  const [busy, setBusy] = useState(false);
  const [instruction, setInstruction] = useState<Record<string, string>>({});
  const [thinking, setThinking] = useState<Record<string, boolean>>({});

  const agentsRef = useRef<AiAgentRow[]>([]);
  agentsRef.current = agents;
  const channelRef = useRef<any>(null);
  const lastTurnRef = useRef<Record<string, number>>({});
  const answeredPollsRef = useRef<Set<string>>(new Set());
  const seenChatRef = useRef<Set<string>>(new Set());
  const audioCtxRef = useRef<AudioContext | null>(null);
  const destRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const publishedRef = useRef(false);
  const speakingQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  const upsertAgent = useCallback((row: AiAgentRow) => {
    setAgents((prev) => {
      const next = prev.filter((a) => a.id !== row.id);
      return [...next, row].sort((a, b) => a.created_at.localeCompare(b.created_at));
    });
  }, []);

  const logEvent = useCallback(async (agent: AiAgentRow, type: string, content: string, meta: Record<string, any> = {}) => {
    const ev: AgentEventRow = {
      id: uid(), agent_id: agent.id, session_id: session.id, event_type: type,
      content, meta: { agentName: agent.name, role: agent.role, ...meta }, created_at: new Date().toISOString(),
    };
    setEvents((prev) => [...prev.slice(-79), ev]);
    channelRef.current?.send({ type: 'broadcast', event: 'agent-event', payload: ev }).catch?.(() => {});
    window.dispatchEvent(new CustomEvent('nb-ai-agent-event', { detail: { agent, event: ev, local: true } }));
    if (supabase && !agent.localOnly) {
      void supabase.from('ai_agent_events').insert({
        id: ev.id, agent_id: agent.id, session_id: session.id,
        event_type: type, content, meta: ev.meta,
      }).then(() => {}, () => {});
    }
    return ev;
  }, [session.id]);

  // Load agents/events + realtime + broadcast fallback (works pre-migration too)
  useEffect(() => {
    if (!supabase) return;
    let alive = true;
    void (async () => {
      const { data } = await supabase.from('ai_agents').select('*')
        .eq('session_id', session.id).order('created_at', { ascending: true });
      if (alive && data) setAgents(data as AiAgentRow[]);
      const { data: evs } = await supabase.from('ai_agent_events').select('*')
        .eq('session_id', session.id).order('created_at', { ascending: true }).limit(80);
      if (alive && evs) setEvents(evs as AgentEventRow[]);
    })();
    const ch = supabase.channel(`ai-agent:${session.id}`, { config: { broadcast: { self: false } } });
    channelRef.current = ch;
    ch.on('broadcast', { event: 'agent-upsert' }, ({ payload }: any) => { if (payload?.id) upsertAgent(payload); })
      .on('broadcast', { event: 'agent-event' }, ({ payload }: any) => {
        if (!payload?.id) return;
        setEvents((prev) => (prev.some((e) => e.id === payload.id) ? prev : [...prev.slice(-79), payload]));
        const agent = agentsRef.current.find((a) => a.id === payload.agent_id);
        window.dispatchEvent(new CustomEvent('nb-ai-agent-event', { detail: { agent, event: payload } }));
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_agents', filter: `session_id=eq.${session.id}` },
        (payload: any) => { if (payload.new?.id) upsertAgent(payload.new); })
      .subscribe();
    return () => { alive = false; channelRef.current = null; void supabase?.removeChannel(ch); };
  }, [session.id, upsertAgent]);

  const patchAgent = useCallback(async (agent: AiAgentRow, patch: Partial<AiAgentRow>) => {
    const next = { ...agent, ...patch };
    upsertAgent(next);
    channelRef.current?.send({ type: 'broadcast', event: 'agent-upsert', payload: next }).catch?.(() => {});
    if (supabase && !agent.localOnly) {
      const { localOnly, ...dbPatch } = patch as any;
      void supabase.from('ai_agents').update(dbPatch).eq('id', agent.id).then(() => {}, () => {});
    }
    return next;
  }, [upsertAgent]);

  /* ---------- Voice: Gemini TTS -> virtual mic track ---------- */
  const ensureAudioGraph = useCallback(async () => {
    if (!audioCtxRef.current) {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      audioCtxRef.current = new Ctx();
      destRef.current = audioCtxRef.current.createMediaStreamDestination();
    }
    if (audioCtxRef.current.state === 'suspended') await audioCtxRef.current.resume().catch(() => {});
    return { ctx: audioCtxRef.current, dest: destRef.current! };
  }, []);

  const speak = useCallback((agent: AiAgentRow, text: string): Promise<void> => {
    const run = async () => {
      if (!text.trim()) return;
      await patchAgent(agent, { speaking: true });
      try {
        if (!supabase) throw new Error('غير متصل');
        const { data } = await supabase.auth.getSession();
        const token = data?.session?.access_token;
        const res = await fetch('/api/gemini/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({
            text: text.slice(0, 1200), voiceName: agent.voice_name || 'Kore',
            style: `You are ${agent.name}, an AI ${ROLE_LABEL[agent.role]} in an Egyptian physics class. ${agent.personality || ''} Speak naturally, warmly, at a clear pace.`,
          }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.audioBase64) throw new Error(body?.error || 'تعذر توليد الصوت');
        const rate = Number(/rate=(\d+)/.exec(body.mimeType || '')?.[1] || 24000);
        const bin = atob(body.audioBase64);
        const pcm = new Int16Array(bin.length / 2);
        for (let i = 0; i < pcm.length; i++) pcm[i] = (bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8)) << 16 >> 16;
        const { ctx, dest } = await ensureAudioGraph();
        const buffer = ctx.createBuffer(1, pcm.length, rate);
        const chData = buffer.getChannelData(0);
        for (let i = 0; i < pcm.length; i++) chData[i] = pcm[i] / 32768;
        // Publish virtual mic once; subsequent speech flows through same track.
        if (mediaAdapter && !publishedRef.current) {
          const track = dest.stream.getAudioTracks()[0];
          if (track) publishedRef.current = await mediaAdapter.publishAgentAudio(track, dest.stream).catch(() => false);
        }
        await new Promise<void>((resolve) => {
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.connect(dest);            // -> virtual mic (Daily/P2P)
          src.connect(ctx.destination); // host hears it too
          src.onended = () => resolve();
          src.start();
        });
      } catch (err: any) {
        toast(`صوت ${agent.name}: ${String(err?.message || 'تعذر النطق')}`, 'err');
      } finally {
        const cur = agentsRef.current.find((a) => a.id === agent.id) || agent;
        await patchAgent(cur, { speaking: false });
      }
    };
    speakingQueueRef.current = speakingQueueRef.current.then(run, run);
    return speakingQueueRef.current;
  }, [ensureAudioGraph, mediaAdapter, patchAgent]);

  /* ---------- Context + brain ---------- */
  const gatherContext = useCallback(async (extra = '') => {
    const lines: string[] = [`الحصة: ${session.title}`, `المعلم: ${userName}`];
    if (extra) lines.push(extra);
    try {
      const board = await gatherBoardContext({ fallbackAll: true });
      if (board.text) lines.push(`محتوى السبورة الحالي:\n${board.text.slice(0, 4000)}`);
    } catch {}
    if (supabase) {
      const { data: msgs } = await supabase.from('chat_messages').select('sender_id,content,created_at')
        .eq('session_id', session.id).order('created_at', { ascending: false }).limit(12);
      if (msgs?.length) {
        lines.push('آخر رسائل الشات:\n' + msgs.reverse().map((m: any) =>
          `${m.sender_id === session.teacher_id ? 'المعلم' : 'طالب'}: ${String(m.content).slice(0, 300)}`).join('\n'));
      }
      const { data: poll } = await supabase.from('polls').select('*')
        .eq('session_id', session.id).eq('is_active', true).order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (poll) {
        const opts = (Array.isArray(poll.options) ? poll.options : []).map((o: any, i: number) =>
          `${i}: ${typeof o === 'string' ? o : o?.label ?? ''}`).join(' | ');
        lines.push(`استطلاع نشط الآن: ${poll.question}\nالاختيارات: ${opts}`);
      }
    }
    const recent = events.slice(-8).map((e) => `${e.meta?.agentName || 'AI'} (${e.event_type}): ${e.content || ''}`);
    if (recent.length) lines.push('آخر أفعال الوكلاء:\n' + recent.join('\n'));
    return lines.join('\n\n');
  }, [events, session.id, session.teacher_id, session.title, userName]);

  const personaPrompt = useCallback((agent: AiAgentRow, instructionText: string) => {
    const presetDef = PRESETS.find((p) => p.id === agent.preset);
    return [
      `اسمك ${agent.name}، ودورك في الحصة: ${ROLE_LABEL[agent.role]} (وكيل ذكاء اصطناعي ظاهر بشارة AI).`,
      agent.role === 'student' && presetDef ? `نوعك كطالب: ${presetDef.label} — ${presetDef.persona}` : '',
      agent.role === 'assistant' ? 'أنت مساعد المعلم: رد على أسئلة الشات، لخّص، اقترح أسئلة، ونبّه بلطف. لا تشرح بدل المعلم إلا لو طلب.' : '',
      agent.role === 'teacher' ? 'أنت معلم: اشرح خطوة بخطوة بأمثلة، اكتب على السبورة، واعمل استطلاعات للتأكد من الفهم.' : '',
      agent.personality ? `شخصيتك كما حددها المعلم: ${agent.personality}` : '',
      instructionText ? `تعليمات المعلم الآن: ${instructionText}` : '',
    ].filter(Boolean).join('\n');
  }, []);

  const executeAction = useCallback(async (agent: AiAgentRow, act: any) => {
    const p = normPerms(agent.role, agent.permissions);
    const action = String(act?.action || 'none');
    const text = String(act?.text || '').trim();
    if (action === 'none' || agent.status !== 'active') return;
    if (action === 'poll_answer' && p.poll) {
      const choice = Number(act.pollChoice);
      await logEvent(agent, 'poll_answer', text || `اختار الاختيار ${choice + 1}`, { choice });
      if (text && p.chat) await logEvent(agent, 'chat', text);
      return;
    }
    if (action === 'raise_hand' && p.raiseHand) {
      await patchAgent(agent, { hand_raised: true });
      await logEvent(agent, 'raise_hand', text || 'رفع إيده');
      if (text && p.voice) void speak(agent, text);
      window.setTimeout(() => {
        const cur = agentsRef.current.find((a) => a.id === agent.id);
        if (cur?.hand_raised) void patchAgent(cur, { hand_raised: false });
      }, 45000);
      return;
    }
    if (action === 'reaction' && p.reactions) {
      const effectId = String(act.reaction || 'applause');
      triggerReactionBurst({ effectId: effectId as any, senderName: `🤖 ${agent.name} (AI)` });
      await logEvent(agent, 'reaction', text || effectId, { effectId });
      return;
    }
    if (action === 'draw' && p.draw) {
      const boardText = String(act.boardText || text).trim();
      if (boardText) { createMdBlock(`🤖 **${agent.name} (AI)**\n\n${boardText}`); await logEvent(agent, 'draw', boardText); }
      if (text && p.voice) void speak(agent, text);
      return;
    }
    if (action === 'create_poll' && p.createPoll && supabase) {
      const q = String(act.pollQuestion || '').trim();
      const opts = (Array.isArray(act.pollOptions) ? act.pollOptions : []).map(String).filter(Boolean).slice(0, 4);
      if (q && opts.length >= 2) {
        const { error } = await supabase.rpc('create_poll', {
          p_session_id: session.id, p_question: q,
          p_options: opts.map((label: string) => ({ label, isCorrect: false })), p_allow_multiple: false,
        });
        if (!error) await logEvent(agent, 'create_poll', q, { options: opts });
        else await logEvent(agent, 'error', `تعذر إنشاء الاستطلاع: ${error.message}`);
      }
      if (text && p.voice) void speak(agent, text);
      return;
    }
    // speak / chat default
    if (text) {
      if (p.chat) await logEvent(agent, 'chat', text);
      if (p.voice && (action === 'speak' || act.speak)) void speak(agent, text);
    }
  }, [logEvent, patchAgent, session.id, speak]);

  const runTurn = useCallback(async (agent: AiAgentRow, instructionText = '', extraContext = '', force = false) => {
    if (!isTeacher || agent.status !== 'active' || thinking[agent.id]) return;
    const now = Date.now();
    if (!force && now - (lastTurnRef.current[agent.id] || 0) < 35000) return;
    lastTurnRef.current[agent.id] = now;
    setThinking((t) => ({ ...t, [agent.id]: true }));
    try {
      const context = await gatherContext(extraContext);
      const data = await callGeminiAssist({
        mode: 'agent_turn', prompt: personaPrompt(agent, instructionText), context,
      });
      await executeAction(agent, data?.agent || {});
    } catch (err: any) {
      await logEvent(agent, 'error', String(err?.message || 'تعذر تفاعل الوكيل'));
    } finally {
      if (mountedRef.current) setThinking((t) => ({ ...t, [agent.id]: false }));
    }
  }, [executeAction, gatherContext, isTeacher, logEvent, personaPrompt, thinking]);

  /* ---------- Triggers: polls, chat, proactive ---------- */
  useEffect(() => {
    if (!isTeacher || !supabase) return;
    const client = supabase;
    const pollTimer = window.setInterval(async () => {
      const { data: poll } = await client.from('polls').select('*')
        .eq('session_id', session.id).eq('is_active', true)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!poll) return;
      for (const agent of agentsRef.current) {
        if (agent.status !== 'active' || agent.role !== 'student') continue;
        const key = `${agent.id}:${poll.id}`;
        if (answeredPollsRef.current.has(key)) continue;
        answeredPollsRef.current.add(key);
        const delay = PRESETS.find((x) => x.id === agent.preset)?.delayMs ?? 9000;
        if (agent.preset === 'shy' && Math.random() < 0.3) {
          void logEvent(agent, 'poll_skip', 'ما جاوبش على الاستطلاع ده (خجول)');
          continue;
        }
        window.setTimeout(() => void runTurn(agent,
          'في استطلاع نشط الآن، جاوب عليه كطالب بمستواك: اختر poll_answer وحدد pollChoice، واكتب تعليل قصير في text.',
          '', true), delay);
      }
    }, 6000);

    const chatTimer = window.setInterval(async () => {
      const { data: msgs } = await client.from('chat_messages').select('id,sender_id,content,created_at')
        .eq('session_id', session.id).order('created_at', { ascending: false }).limit(5);
      for (const m of (msgs || []).reverse()) {
        if (seenChatRef.current.has(m.id)) continue;
        seenChatRef.current.add(m.id);
        if (m.sender_id === userId) continue;
        for (const agent of agentsRef.current) {
          if (agent.status !== 'active') continue;
          const p = normPerms(agent.role, agent.permissions);
          if (!p.listenChat) continue;
          const mentions = String(m.content).includes(agent.name) || /سيجما|sigma/i.test(String(m.content));
          if (agent.role === 'assistant' || mentions) {
            void runTurn(agent, 'في رسالة جديدة في الشات، رد عليها لو محتاجة رد أو مساعدة.', `رسالة الشات الجديدة: ${String(m.content).slice(0, 500)}`);
          }
        }
      }
    }, 8000);

    const autoTimer = window.setInterval(() => {
      for (const agent of agentsRef.current) {
        if (agent.status !== 'active') continue;
        if (!normPerms(agent.role, agent.permissions).auto) continue;
        if (Math.random() < 0.45) void runTurn(agent, 'شارك تلقائيًا لو في حاجة مفيدة: سؤال، تعليق، تفاعل، أو رفع يد. لو مفيش، اختر none.');
      }
    }, 100000);

    return () => { clearInterval(pollTimer); clearInterval(chatTimer); clearInterval(autoTimer); };
  }, [isTeacher, logEvent, runTurn, session.id, userId]);

  /* ---------- Listen: teacher voice via Web Speech (ar-EG, Chrome) ---------- */
  useEffect(() => {
    if (!isTeacher) return;
    const Rec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!Rec) return;
    let stopped = false; let rec: any = null; let restartTimer = 0;
    const start = () => {
      if (stopped) return;
      const listening = agentsRef.current.filter((a) => a.status === 'active' && normPerms(a.role, a.permissions).listenChat);
      if (!listening.length) { restartTimer = window.setTimeout(start, 8000); return; }
      rec = new Rec();
      rec.lang = 'ar-EG'; rec.continuous = true; rec.interimResults = false;
      rec.onresult = (ev: any) => {
        const transcript = Array.from(ev.results).slice(ev.resultIndex)
          .map((r: any) => r[0]?.transcript || '').join(' ').trim();
        if (!transcript || agentsRef.current.some((a) => a.speaking)) return;
        for (const agent of agentsRef.current) {
          if (agent.status !== 'active' || !normPerms(agent.role, agent.permissions).listenChat) continue;
          const addressed = transcript.includes(agent.name) || /سيجما|sigma/i.test(transcript);
          const isQuestion = /[؟?]|مين|إيه|ايه|ليه|ازاي|إزاي|كام|جاوب|قول/.test(transcript);
          if (addressed || (agent.role !== 'assistant' && isQuestion)) {
            void runTurn(agent, 'المعلم اتكلم صوت دلوقتي، رد أو شارك لو الكلام موجه ليك أو سؤال للفصل.',
              `كلام المعلم صوتًا: ${transcript.slice(0, 600)}`);
          }
        }
      };
      rec.onend = () => { if (!stopped) restartTimer = window.setTimeout(start, 1500); };
      rec.onerror = () => { try { rec.stop(); } catch {} };
      try { rec.start(); } catch { restartTimer = window.setTimeout(start, 8000); }
    };
    start();
    return () => { stopped = true; clearTimeout(restartTimer); try { rec?.stop(); } catch {} };
  }, [isTeacher, runTurn]);

  // Stop virtual mic when no active agents / unmount (host only)
  useEffect(() => {
    if (!isTeacher) return;
    if (!agents.some((a) => a.status === 'active') && publishedRef.current) {
      publishedRef.current = false;
      void mediaAdapter?.stopAgentAudio().catch(() => {});
    }
  }, [agents, isTeacher, mediaAdapter]);
  useEffect(() => () => { void mediaAdapter?.stopAgentAudio().catch(() => {}); }, [mediaAdapter]);

  /* ---------- Add / stop ---------- */
  const addAgent = async () => {
    if (!isTeacher || busy) return;
    setBusy(true);
    const presetDef = PRESETS.find((x) => x.id === preset);
    const row: AiAgentRow = {
      id: uid(), session_id: session.id, teacher_id: userId,
      name: name.trim() || DEFAULT_NAME[role], role,
      preset: role === 'student' ? preset : null,
      personality: personality.trim() || (role === 'student' ? presetDef?.persona || '' : ''),
      voice_name: voiceName, permissions: perms, status: 'active',
      hand_raised: false, speaking: false, created_at: new Date().toISOString(),
    };
    let saved = row;
    if (supabase) {
      const { data, error } = await supabase.from('ai_agents').insert({
        id: row.id, session_id: row.session_id, teacher_id: row.teacher_id, name: row.name,
        role: row.role, preset: row.preset, personality: row.personality,
        voice_name: row.voice_name, permissions: row.permissions, status: 'active',
      }).select('*').maybeSingle();
      if (error || !data) {
        saved = { ...row, localOnly: true };
        toast('الوكيل اشتغل محليًا — شغّل migration-ai-agent.sql عشان يتحفظ ويظهر لكل الطلاب', 'err');
      } else saved = data as AiAgentRow;
    }
    upsertAgent(saved);
    channelRef.current?.send({ type: 'broadcast', event: 'agent-upsert', payload: saved }).catch?.(() => {});
    await logEvent(saved, 'join', `انضم للحصة كـ${ROLE_LABEL[role]}${role === 'student' ? ` (${presetDef?.label})` : ''}`);
    setShowForm(false); setBusy(false);
    window.setTimeout(() => void runTurn(saved,
      role === 'student' ? 'عرّف بنفسك بجملة قصيرة وحماسية كطالب جديد في الحصة.'
        : role === 'assistant' ? 'عرّف بنفسك كمساعد معلم وقول هتساعد في إيه.'
        : 'رحّب بالطلاب كمعلم وقول هنبدأ بإيه النهاردة.', '', true), 600);
  };

  const stopAgent = async (agent: AiAgentRow) => {
    const stopped = await patchAgent(agent, { status: 'stopped', speaking: false, hand_raised: false, stopped_at: new Date().toISOString() });
    await logEvent(stopped, 'stop', 'أوقفه المعلم');
    toast(`تم إيقاف ${agent.name} (AI)`, 'ok');
  };

  const active = agents.filter((a) => a.status === 'active');
  const inputCls = 'h-9 w-full rounded-lg border border-white/12 bg-[#101B36] px-2 text-[12px] text-[#F4F7FF]';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-bold text-[#A8B6D8]">وكلاء الذكاء الاصطناعي ({active.length})</span>
        {isTeacher && (
          <button type="button" onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md bg-[#7C3AED]/25 px-2 py-0.5 text-[10.5px] font-bold text-[#C4B5FD] hover:bg-[#7C3AED]/40 cursor-pointer">
            <Bot className="h-3 w-3" /> إضافة AI Agent
          </button>
        )}
      </div>

      {isTeacher && showForm && (
        <div className="rounded-xl border border-[#7C3AED]/40 bg-[#050A18]/80 p-2.5 space-y-2">
          <div className="grid grid-cols-3 gap-1.5">
            {(Object.keys(ROLE_LABEL) as AiAgentRole[]).map((r) => (
              <button key={r} type="button"
                onClick={() => { setRole(r); setName(DEFAULT_NAME[r]); setPerms(defaultPerms(r)); }}
                className={`h-8 rounded-lg text-[12px] font-bold cursor-pointer ${role === r ? 'bg-[#7C3AED] text-white' : 'bg-[#101B36] text-[#A8B6D8]'}`}>
                {ROLE_LABEL[r]}
              </button>
            ))}
          </div>
          {role === 'student' && (
            <div className="grid grid-cols-3 gap-1.5">
              {PRESETS.map((p) => (
                <button key={p.id} type="button" title={p.desc} onClick={() => setPreset(p.id)}
                  className={`rounded-lg px-1 py-1.5 text-[11px] font-bold cursor-pointer ${preset === p.id ? 'bg-[#2E7CF6] text-white' : 'bg-[#101B36] text-[#A8B6D8]'}`}>
                  {p.label}<span className="block text-[9.5px] font-normal opacity-80">{p.desc}</span>
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            <label className="space-y-1"><span className="text-[#A8B6D8]">الاسم</span>
              <input value={name} onChange={(e) => setName(e.target.value)} className={inputCls} /></label>
            <label className="space-y-1"><span className="text-[#A8B6D8]">الصوت (Gemini)</span>
              <select value={voiceName} onChange={(e) => setVoiceName(e.target.value)} className={inputCls}>
                {VOICES.map((v) => <option key={v} value={v}>{v}</option>)}
              </select></label>
          </div>
          <label className="block space-y-1"><span className="text-[#A8B6D8]">الشخصية</span>
            <textarea value={personality} onChange={(e) => setPersonality(e.target.value)} rows={2}
              placeholder="مثال: مرح، بيحب أمثلة من الحياة، بيسأل كتير…"
              className="w-full rounded-lg border border-white/12 bg-[#101B36] px-2 py-1.5 text-[12px] text-[#F4F7FF]" /></label>
          <div>
            <div className="text-[#A8B6D8] mb-1">الصلاحيات في الحصة</div>
            <div className="flex flex-wrap gap-1">
              {PERM_LABELS.filter((x) => x.key !== 'createPoll' || role !== 'student').map(({ key, label }) => (
                <button key={key} type="button" onClick={() => setPerms((p) => ({ ...p, [key]: !p[key] }))}
                  className={`rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold cursor-pointer ${perms[key] ? 'bg-[#34D399]/20 text-[#34D399]' : 'bg-white/5 text-[#7286B3]'}`}>
                  {label}: {perms[key] ? 'نعم' : 'لا'}
                </button>
              ))}
            </div>
          </div>
          <button type="button" disabled={busy} onClick={() => void addAgent()}
            className="inline-flex h-8 w-full items-center justify-center gap-1 rounded-lg bg-[#7C3AED] text-[12px] font-bold text-white disabled:opacity-50 cursor-pointer">
            <Play className="h-3.5 w-3.5" /> {busy ? 'بيضيف…' : 'إضافة الوكيل للحصة'}
          </button>
        </div>
      )}

      {!active.length && !showForm && (
        <div className="rounded-xl bg-[#101B36]/50 py-3 text-center text-[#A8B6D8]">لا يوجد وكلاء AI في الحصة</div>
      )}

      {active.map((agent) => (
        <div key={agent.id} className="rounded-xl border border-[#7C3AED]/35 bg-[#101B36]/80 px-2.5 py-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${agent.speaking ? 'bg-[#34D399] ring-2 ring-[#34D399]/40' : 'bg-[#A78BFA]'}`} />
              <span className="truncate font-semibold">{agent.name}</span>
              <span className="shrink-0 rounded bg-[#7C3AED] px-1 py-px text-[9.5px] font-black text-white">🤖 AI</span>
              <span className="shrink-0 text-[10.5px] text-[#A8B6D8]">
                {ROLE_LABEL[agent.role]}{agent.preset ? ` · ${PRESETS.find((p) => p.id === agent.preset)?.label || agent.preset}` : ''}
              </span>
              {agent.hand_raised && <Hand className="h-3.5 w-3.5 shrink-0 text-[#FBBF24]" />}
              {agent.speaking && <Mic className="h-3.5 w-3.5 shrink-0 text-[#34D399]" />}
            </div>
            {isTeacher && (
              <button type="button" title="إيقاف فوري" onClick={() => void stopAgent(agent)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-[#FB7185]/20 px-2 text-[11px] font-bold text-[#FB7185] hover:bg-[#FB7185]/35 cursor-pointer">
                <OctagonX className="h-3.5 w-3.5" /> إيقاف
              </button>
            )}
          </div>
          {isTeacher && (
            <div className="flex gap-1.5">
              <input value={instruction[agent.id] || ''}
                onChange={(e) => setInstruction((s) => ({ ...s, [agent.id]: e.target.value }))}
                placeholder={agent.role === 'teacher' ? 'اشرح… / اعمل استطلاع عن…' : agent.role === 'assistant' ? 'لخّص… / اقترح سؤال…' : 'جاوب… / اسأل عن…'}
                className="h-8 min-w-0 flex-1 rounded-lg border border-white/12 bg-[#050A18]/70 px-2 text-[11.5px] text-[#F4F7FF]" />
              <button type="button" disabled={thinking[agent.id]}
                onClick={() => void runTurn(agent, instruction[agent.id] || 'تفاعل مع الحصة الآن بشكل مفيد.', '', true)}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-[#2E7CF6]/25 px-2 text-[11px] font-bold text-[#7DD3FC] disabled:opacity-50 cursor-pointer">
                <Sparkles className="h-3.5 w-3.5" /> {thinking[agent.id] ? 'بيفكر…' : 'تفاعل'}
              </button>
            </div>
          )}
        </div>
      ))}

      {events.length > 0 && (
        <details className="rounded-xl border border-white/10 bg-[#050A18]/60 px-2.5 py-1.5">
          <summary className="cursor-pointer text-[11.5px] font-bold text-[#A8B6D8]">
            <MessageSquare className="inline h-3 w-3" /> سجل الوكلاء ({events.length})
          </summary>
          <div className="mt-1.5 max-h-40 space-y-1 overflow-y-auto">
            {[...events].reverse().slice(0, 30).map((e) => (
              <div key={e.id} className="text-[11px] leading-relaxed text-[#C9D6F5]">
                <b className="text-[#C4B5FD]">🤖 {e.meta?.agentName || 'AI'}</b>
                <span className="text-[#7286B3]"> · {e.event_type} · {new Date(e.created_at).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}</span>
                <div className="whitespace-pre-wrap">{e.content}</div>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
};
