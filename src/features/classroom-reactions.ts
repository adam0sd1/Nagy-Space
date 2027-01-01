import { getEffectiveBoardVolume } from '../core/audio-output';
import { el, esc } from '../core/dom';
import { resolveEmojiAssetUrl } from './telegram-emojis';
import telegramEmojisRaw from '../data/telegram-emojis.json';

export interface TelegramEmojiItem {
  id: string;
  name: string;
  category: string;
  path: string;
  url: string;
  code: string;
}

const EMOJI_BY_ID = new Map<string, TelegramEmojiItem>(
  (telegramEmojisRaw as TelegramEmojiItem[]).map((item) => [item.id, item])
);

function stickerUrl(id: string): string {
  return resolveEmojiAssetUrl(EMOJI_BY_ID.get(id)?.url || '');
}

export type MotivationalEffectId =
  | 'likes'
  | 'applause'
  | 'celebrate'
  | 'surprise'
  | 'hundred'
  | 'first'
  | 'second'
  | 'third'
  | 'trophy'
  | 'star'
  | 'fire'
  | 'crown'
  | 'hearts'
  | 'genius'
  | 'graduation'
  | 'rocket'
  | 'understood'
  | 'confused'
  | 'question';

export type ReactionMotion =
  | 'bottom-to-center'
  | 'top-to-center'
  | 'left-to-center'
  | 'center-fade'
  | 'bottom-left-to-center';

export interface MotivationalEffectDef {
  id: MotivationalEffectId;
  label: string;
  bannerText: string;
  fallbackEmoji: string;
  stickerId: string;
  motion: ReactionMotion;
  accent: string;
  palette: string[];
  badgeText?: string;
  soundNotes: number[];
}

export const MOTIVATIONAL_EFFECTS: MotivationalEffectDef[] = [
  {
    id: 'likes',
    label: 'لايكات',
    bannerText: 'إعجاب كبير من الفصل!',
    fallbackEmoji: '👍',
    stickerId: 'People/Thumbs Up',
    motion: 'left-to-center',
    accent: '#2E7CF6',
    palette: ['#2E7CF6', '#34D399', '#a9c1ff'],
    soundNotes: [523.25, 659.25]
  },
  {
    id: 'applause',
    label: 'تصفيق حار',
    bannerText: 'تصفيق حار وتشجيع رائع!',
    fallbackEmoji: '👏',
    stickerId: 'People/Clapping Hands',
    motion: 'bottom-to-center',
    accent: '#FBBF24',
    palette: ['#FBBF24', '#ffd86b', '#2E7CF6'],
    soundNotes: [440, 554.37, 659.25]
  },
  {
    id: 'celebrate',
    label: 'تأثير احتفال',
    bannerText: 'احتفال مميز وإنجاز رائع!',
    fallbackEmoji: '🎉',
    stickerId: 'Activity/Party Popper',
    motion: 'bottom-to-center',
    accent: '#ff7eb6',
    palette: ['#ff7eb6', '#FBBF24', '#34D399', '#2E7CF6'],
    soundNotes: [523.25, 659.25, 783.99, 1046.5]
  },
  {
    id: 'surprise',
    label: 'مفاجئة!',
    bannerText: 'مفاجأة رائعة للطلاب!',
    fallbackEmoji: '🤩',
    stickerId: 'Smileys/Star Struck',
    motion: 'bottom-to-center',
    accent: '#c49bff',
    palette: ['#c49bff', '#FBBF24', '#ff7eb6', '#2E7CF6'],
    soundNotes: [587.33, 739.99, 880, 1174.66]
  },
  {
    id: 'hundred',
    label: '100%',
    bannerText: 'درجة كاملة 100% — ممتاز!',
    fallbackEmoji: '💯',
    stickerId: 'Symbols/Hundred Points',
    motion: 'bottom-to-center',
    accent: '#ff6b6b',
    palette: ['#ff6b6b', '#FBBF24', '#ffffff'],
    badgeText: '100%',
    soundNotes: [659.25, 783.99, 1046.5]
  },
  {
    id: 'first',
    label: 'المركز الأول',
    bannerText: 'المركز الأول — بطل الحصة!',
    fallbackEmoji: '🥇',
    stickerId: 'Activity/1st Place Medal',
    motion: 'top-to-center',
    accent: '#ffd700',
    palette: ['#ffd700', '#FBBF24', '#fff3a8'],
    badgeText: '#1',
    soundNotes: [523.25, 659.25, 783.99, 1046.5]
  },
  {
    id: 'second',
    label: 'المركز الثاني',
    bannerText: 'المركز الثاني — أداء متألق!',
    fallbackEmoji: '🥈',
    stickerId: 'Activity/2nd Place Medal',
    motion: 'top-to-center',
    accent: '#cfd8e8',
    palette: ['#cfd8e8', '#a9c1ff', '#ffffff'],
    badgeText: '#2',
    soundNotes: [493.88, 622.25, 739.99]
  },
  {
    id: 'third',
    label: 'المركز الثالث',
    bannerText: 'المركز الثالث — مجهود رائع!',
    fallbackEmoji: '🥉',
    stickerId: 'Activity/3rd Place Medal',
    motion: 'top-to-center',
    accent: '#e69b67',
    palette: ['#e69b67', '#FBBF24', '#ffbe8f'],
    badgeText: '#3',
    soundNotes: [440, 554.37, 659.25]
  },
  {
    id: 'trophy',
    label: 'كأس التفوق',
    bannerText: 'كأس التفوق والتميز!',
    fallbackEmoji: '🏆',
    stickerId: 'Activity/Trophy',
    motion: 'bottom-to-center',
    accent: '#ffd700',
    palette: ['#ffd700', '#FBBF24', '#ff9f43'],
    soundNotes: [523.25, 659.25, 783.99, 1046.5]
  },
  {
    id: 'star',
    label: 'نجم التميز',
    bannerText: 'نجم الحصة المتألق!',
    fallbackEmoji: '🌟',
    stickerId: 'Animals and Nature/Glowing Star',
    motion: 'center-fade',
    accent: '#FBBF24',
    palette: ['#FBBF24', '#ffe066', '#2E7CF6'],
    soundNotes: [587.33, 783.99, 987.77]
  },
  {
    id: 'fire',
    label: 'حماس مشتعل',
    bannerText: 'حماس وتفاعل رائع!',
    fallbackEmoji: '🔥',
    stickerId: 'Animals and Nature/Fire',
    motion: 'bottom-to-center',
    accent: '#ff7b54',
    palette: ['#ff7b54', '#ffb26b', '#ffd56b'],
    soundNotes: [493.88, 659.25, 880]
  },
  {
    id: 'crown',
    label: 'تاج الإبداع',
    bannerText: 'إبداع يستحق التتويج!',
    fallbackEmoji: '👑',
    stickerId: 'Objects/Crown',
    motion: 'top-to-center',
    accent: '#ffd700',
    palette: ['#ffd700', '#c49bff', '#FBBF24'],
    soundNotes: [523.25, 783.99, 1046.5]
  },
  {
    id: 'hearts',
    label: 'قلوب وتشجيع',
    bannerText: 'محبة وتشجيع للجميع!',
    fallbackEmoji: '❤️',
    stickerId: 'Symbols/Red Heart',
    motion: 'bottom-to-center',
    accent: '#ff6b8b',
    palette: ['#ff6b8b', '#ff8fa3', '#ffb3c1'],
    soundNotes: [523.25, 659.25, 783.99]
  },
  {
    id: 'genius',
    label: 'فكرة عبقرية',
    bannerText: 'إجابة ذكية وفكرة عبقرية!',
    fallbackEmoji: '💡',
    stickerId: 'Objects/Light Bulb',
    motion: 'bottom-to-center',
    accent: '#3bc9db',
    palette: ['#3bc9db', '#FBBF24', '#34D399'],
    soundNotes: [659.25, 880, 1174.66]
  },
  {
    id: 'graduation',
    label: 'تقدير وتفوق',
    bannerText: 'تفوق علمي مشرّف!',
    fallbackEmoji: '🎓',
    stickerId: 'Objects/Graduation Cap',
    motion: 'bottom-to-center',
    accent: '#34D399',
    palette: ['#34D399', '#2E7CF6', '#FBBF24'],
    soundNotes: [523.25, 659.25, 783.99]
  },
  {
    id: 'rocket',
    label: 'انطلاقة صاروخية',
    bannerText: 'تقدم سريع وانطلاقة قوية!',
    fallbackEmoji: '🚀',
    stickerId: 'Travel and Places/Rocket',
    motion: 'bottom-left-to-center',
    accent: '#2E7CF6',
    palette: ['#2E7CF6', '#ff7b54', '#FBBF24'],
    soundNotes: [440, 587.33, 880, 1174.66]
  },
  { id:'understood', label:'فهمت', bannerText:'فهمت يا مستر ✅', fallbackEmoji:'✅', stickerId:'Symbols/Check Mark Button', motion:'bottom-to-center', accent:'#34D399', palette:['#34D399','#FBBF24'], soundNotes:[659.25,783.99] },
  { id:'confused', label:'مش فاهم', bannerText:'مش فاهم، ممكن تعيد؟ 🤔', fallbackEmoji:'🤔', stickerId:'Smileys/Thinking Face', motion:'bottom-to-center', accent:'#FBBF24', palette:['#FBBF24','#FB7185'], soundNotes:[392,329.63] },
  { id:'question', label:'سؤال', bannerText:'عندي سؤال يا مستر ❓', fallbackEmoji:'❓', stickerId:'Symbols/Question Mark', motion:'bottom-to-center', accent:'#38BDF8', palette:['#38BDF8','#2E7CF6'], soundNotes:[523.25,698.46] }
];

export function getEffectThumbUrl(effect: MotivationalEffectDef): string {
  return stickerUrl(effect.stickerId);
}

const STAGE_ID = 'nb-reaction-stage';
const MAX_STAGE_NODES = 72;
let bannerTimer: ReturnType<typeof setTimeout> | null = null;
let heroTimer: ReturnType<typeof setTimeout> | null = null;
let lastChimeAt = 0;

function ensureStage(): HTMLElement {
  let stage = document.getElementById(STAGE_ID);
  if (!stage) {
    stage = el('div', { id: STAGE_ID, 'aria-hidden': 'true' });
    document.body.appendChild(stage);
  }
  return stage;
}

function playCelebrationChime(notes: number[]): void {
  const now = Date.now();
  if (now - lastChimeAt < 350) return;
  lastChimeAt = now;
  const vol = getEffectiveBoardVolume();
  if (vol <= 0 || !notes.length) return;
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return;
  try {
    const ctx: AudioContext = new AudioCtx();
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const t = ctx.currentTime + idx * 0.085;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.001, 0.11 * vol), t + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.46);
    });
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1200);
  } catch {}
}

function appendEmojiVisual(
  container: HTMLElement,
  url: string,
  fallbackEmoji: string,
  fallbackPx: number,
  alt: string
): void {
  if (url) {
    const img = document.createElement('img');
    img.src = url;
    img.alt = alt;
    img.decoding = 'async';
    img.onerror = () => {
      img.remove();
      const span = document.createElement('span');
      span.className = 'nb-react-fallback';
      span.style.fontSize = `${fallbackPx}px`;
      span.textContent = fallbackEmoji;
      container.appendChild(span);
    };
    container.appendChild(img);
  } else {
    const span = document.createElement('span');
    span.className = 'nb-react-fallback';
    span.style.fontSize = `${fallbackPx}px`;
    span.textContent = fallbackEmoji;
    container.appendChild(span);
  }
}

export interface ReactionBurstPayload {
  effectId: string;
  senderName?: string;
  targetName?: string;
}

export function triggerReactionBurst(payload: ReactionBurstPayload): void {
  const effect =
    MOTIVATIONAL_EFFECTS.find((e) => e.id === payload.effectId) || MOTIVATIONAL_EFFECTS[0];
  const stage = ensureStage();

  // Keep DOM bounded if triggered rapidly
  while (stage.childElementCount > MAX_STAGE_NODES) {
    const first = stage.firstElementChild;
    if (
      first &&
      !first.classList.contains('nb-react-banner') &&
      !first.classList.contains('nb-react-hero')
    ) {
      first.remove();
    } else {
      break;
    }
  }

  playCelebrationChime(effect.soundNotes);

  // Top-center announcement banner
  stage.querySelectorAll('.nb-react-banner').forEach((n) => n.remove());
  if (bannerTimer) {
    clearTimeout(bannerTimer);
    bannerTimer = null;
  }

  const thumbUrl = getEffectThumbUrl(effect);
  const sender = (payload.senderName || '').trim();
  const target = (payload.targetName || '').trim();
  const subtitleParts: string[] = [];
  if (target) subtitleParts.push(`إلى: ${target}`);
  if (sender) subtitleParts.push(`من: ${sender}`);

  const banner = el('div', {
    class: 'nb-react-banner',
    style: `--react-accent:${effect.accent}`
  });
  const icHtml = thumbUrl
    ? `<img src="${esc(thumbUrl)}" alt="${esc(effect.label)}" class="nb-react-banner-img" />`
    : `<span class="nb-react-banner-em">${esc(effect.fallbackEmoji)}</span>`;
  banner.innerHTML =
    icHtml +
    `<div class="nb-react-banner-txt">` +
    `<b>${esc(effect.bannerText)}</b>` +
    (subtitleParts.length ? `<span>${esc(subtitleParts.join(' • '))}</span>` : '') +
    `</div>`;
  stage.appendChild(banner);
  bannerTimer = setTimeout(() => {
    banner.classList.add('out');
    setTimeout(() => banner.remove(), 350);
  }, 3000);

  // Single large centerpiece hero emoji moving to screen center along its configured path
  stage.querySelectorAll('.nb-react-hero').forEach((n) => n.remove());
  if (heroTimer) {
    clearTimeout(heroTimer);
    heroTimer = null;
  }

  const hero = el('div', {
    class: `nb-react-hero motion-${effect.motion}`,
    style: `--react-accent:${effect.accent}`
  });
  const heroGlow = el('div', { class: 'nb-react-hero-glow' });
  hero.appendChild(heroGlow);
  appendEmojiVisual(hero, thumbUrl, effect.fallbackEmoji, 124, effect.label);
  stage.appendChild(hero);
  heroTimer = setTimeout(() => {
    hero.remove();
    heroTimer = null;
  }, 2950);

  // Reduced number of smaller supporting emojis matching the effect's entrance direction
  const subCount = 8;
  for (let i = 0; i < subCount; i++) {
    const size = 34 + Math.round(Math.random() * 18); // 34..52px
    const delay = 60 + i * 75 + Math.round(Math.random() * 90);
    const duration = 2050 + Math.round(Math.random() * 550);
    const rot = (Math.random() - 0.5) * 28;
    const spreadFrac = (i + 0.5) / subCount; // 0..1 across screen evenly
    const styleParts = [
      `width:${size}px`,
      `height:${size}px`,
      `--rot:${rot.toFixed(1)}deg`,
      `animation-delay:${delay}ms`,
      `animation-duration:${duration}ms`
    ];

    if (effect.motion === 'bottom-to-center') {
      const startX = 16 + spreadFrac * 68 + (Math.random() - 0.5) * 6;
      const dx = (50 - startX) * 0.42 + (Math.random() - 0.5) * 6;
      const peakY = -(36 + Math.random() * 24);
      styleParts.push(`left:${startX.toFixed(1)}vw`, `bottom:-68px`, `--sx:${dx.toFixed(1)}vw`, `--sy:${peakY.toFixed(1)}vh`);
    } else if (effect.motion === 'top-to-center') {
      const startX = 16 + spreadFrac * 68 + (Math.random() - 0.5) * 6;
      const dx = (50 - startX) * 0.42 + (Math.random() - 0.5) * 6;
      const peakY = 38 + Math.random() * 22;
      styleParts.push(`left:${startX.toFixed(1)}vw`, `top:-68px`, `--sx:${dx.toFixed(1)}vw`, `--sy:${peakY.toFixed(1)}vh`);
    } else if (effect.motion === 'left-to-center') {
      const startY = 24 + spreadFrac * 52 + (Math.random() - 0.5) * 6;
      const dy = (50 - startY) * 0.45 + (Math.random() - 0.5) * 6;
      const travelX = 36 + Math.random() * 24;
      styleParts.push(`left:-68px`, `top:${startY.toFixed(1)}vh`, `--sx:${travelX.toFixed(1)}vw`, `--sy:${dy.toFixed(1)}vh`);
    } else if (effect.motion === 'center-fade') {
      const angle = (i / subCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const radiusX = 13 + Math.random() * 11;
      const radiusY = 12 + Math.random() * 10;
      const ox = Math.cos(angle) * radiusX;
      const oy = Math.sin(angle) * radiusY;
      styleParts.push(
        `left:${(50 + ox).toFixed(1)}vw`,
        `top:${(50 + oy).toFixed(1)}vh`,
        `--sx:${(ox * 0.25).toFixed(1)}vw`,
        `--sy:${(oy * 0.25).toFixed(1)}vh`
      );
    } else {
      // bottom-left-to-center
      const startX = -56 - Math.round(Math.random() * 28);
      const startY = -56 - Math.round(Math.random() * 28);
      const tx = 36 + spreadFrac * 26 + (Math.random() - 0.5) * 8;
      const ty = -(34 + spreadFrac * 24 + (Math.random() - 0.5) * 8);
      styleParts.push(
        `left:${startX}px`,
        `bottom:${startY}px`,
        `--sx:${tx.toFixed(1)}vw`,
        `--sy:${ty.toFixed(1)}vh`
      );
    }

    const node = el('div', {
      class: `nb-react-particle motion-${effect.motion}`,
      style: styleParts.join(';')
    });
    appendEmojiVisual(node, thumbUrl, effect.fallbackEmoji, Math.round(size * 0.78), effect.fallbackEmoji);
    stage.appendChild(node);
    setTimeout(() => node.remove(), delay + duration + 160);
  }

  // Light celebratory confetti (reduced count so screen stays clean around the hero emoji)
  const confettiCount =
    effect.id === 'celebrate' || effect.id === 'surprise' || effect.id === 'first' || effect.id === 'trophy'
      ? 10
      : 6;
  for (let i = 0; i < confettiCount; i++) {
    const startX = 14 + Math.random() * 72;
    const driftX = (Math.random() - 0.5) * 180;
    const fallEnd = 82 + Math.random() * 22;
    const delay = Math.random() * 420;
    const duration = 1800 + Math.random() * 1100;
    const color = effect.palette[i % effect.palette.length] || effect.accent;
    const w = 6 + Math.round(Math.random() * 6);
    const h = 10 + Math.round(Math.random() * 9);

    const piece = el('div', {
      class: 'nb-react-confetti',
      style: [
        `left:${startX.toFixed(2)}vw`,
        `width:${w}px`,
        `height:${h}px`,
        `background:${color}`,
        `--dx:${driftX.toFixed(1)}px`,
        `--fy:${fallEnd.toFixed(1)}vh`,
        `animation-delay:${delay.toFixed(0)}ms`,
        `animation-duration:${duration.toFixed(0)}ms`
      ].join(';')
    });
    stage.appendChild(piece);
    setTimeout(() => piece.remove(), delay + duration + 160);
  }
}

export function destroyReactionStage(): void {
  if (bannerTimer) {
    clearTimeout(bannerTimer);
    bannerTimer = null;
  }
  if (heroTimer) {
    clearTimeout(heroTimer);
    heroTimer = null;
  }
  const stage = document.getElementById(STAGE_ID);
  if (stage) stage.remove();
}
