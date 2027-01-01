import { $, el, esc, nbCloseModal, nbModal, segEl, setRow, switchEl, toast } from '../core/dom';
import { isEdgeHoverOpenEnabled, setEdgeHoverOpenEnabled } from '../core/edge-dock';
import { applyFonts, FONT_META, FONTS, fontForTarget, setFont, SLOTS } from '../core/fonts';
import { ic } from '../core/icons';
import { clearAllFloatingWinLayouts } from '../core/panel-registry';
import { applyBg, syncGrid } from '../core/scene';
import { api, hooks, isStudentRole, lastAppState } from '../core/state';
import {
  getPersonalGeminiKey,
  getRecordingPrefs,
  RECORDING_DEFAULTS,
  saveRecordingPrefs,
  saveUi,
  setPersonalGeminiKey,
  setUiPrefs,
  UI_DEFAULTS,
  uiPrefs,
  type WorkspacePresetId
} from '../core/storage';
import {
  ALL_KNOWN_PANEL_IDS,
  computeDefaultLayout,
  windowManager
} from '../core/window-manager';
import { resetRoomLayout } from '../core/room-layout';
import {
  isStudentReadOnlyPanelLocked,
  PANEL_DEFS,
  togglePin
} from '../ui/panels';
import { testPersonalGeminiKey } from './ai-studio';
import { detectMp4EngineSupport } from './board-recorder';
import { comboFromEvent, isToolAllowed, keyLabel, saveTools, setToolCfg, TOOL_DEFS, toolCfg, toolDef, toolKey } from './tools';

function tabPanels(c: HTMLElement): void {
  const PRESETS: { id: WorkspacePresetId; title: string; desc: string; icon: string }[] = [
    { id: 'focus', title: 'تركيز (Focus)', desc: 'تصغير اللوحات للحواف وإفساح السبورة', icon: 'focus' },
    { id: 'design', title: 'تصميم (Design)', desc: 'الأدوات والخصائص والطبقات جاهزة', icon: 'palette' },
    { id: 'classroom', title: 'حصة (Classroom)', desc: 'إبراز الحصة والشات للدرس التفاعلي', icon: 'users' }
  ];

  const renderPanelRows = () => {
    const mb = $('#nb-modal-body');
    const prevScroll = mb ? mb.scrollTop : 0;
    const snap = windowManager.getSnapshot();
    const studentReadOnlyLocked = isStudentReadOnlyPanelLocked() || snap.studentReadOnlyLocked;

    c.innerHTML = '';
    c.appendChild(
      el(
        'p',
        { class: 'nb-note' },
        ic('info', 14) +
          '<span>اسحب أي لوحة من رأسها لتحريكها أو دمجها في تبويبات، أو صغّرها لحافة الشاشة. الاختصار <b>Ctrl + K</b> يفتح لوحة الأوامر السريعة.</span>'
      )
    );

    c.appendChild(el('div', { class: 'nb-label' }, 'أوضاع العمل السريعة — Workspace Presets'));
    const presetGrid = el('div', { class: 'nb-preset-grid' });
    PRESETS.forEach((p) => {
      const card = el(
        'button',
        {
          type: 'button',
          class: 'nb-preset-card' + (snap.preset === p.id ? ' on' : '')
        },
        `<span class="pc-ic">${ic(p.icon, 16)}</span>` +
          `<span class="pc-txt"><b>${p.title}</b><small>${p.desc}</small></span>`
      );
      card.onclick = () => {
        windowManager.applyWorkspacePreset(p.id);
        hooks.applyAllLayouts();
        toast(`تم تفعيل وضع ${p.title}`, 'ok');
      };
      presetGrid.appendChild(card);
    });
    c.appendChild(presetGrid);

    c.appendChild(
      setRow(
        'pointer',
        'الفتح التلقائي للوحات الحواف عند التمرير',
        'تظهر اللوحة المصغرة تلقائياً عند اقتراب مؤشر الفأرة من سهم الحافة',
        switchEl(isEdgeHoverOpenEnabled(), (v) => setEdgeHoverOpenEnabled(v))
      )
    );

    const orderedIds = Array.from(
      new Set([...ALL_KNOWN_PANEL_IDS, ...Object.keys(snap.windows)])
    ).sort((a, b) => (snap.windows[a]?.order ?? 99) - (snap.windows[b]?.order ?? 99));

    c.appendChild(el('div', { class: 'nb-label', style: 'margin-top:14px' }, `جميع اللوحات والنوافذ (${orderedIds.length})`));

    orderedIds.forEach((id) => {
      const w = snap.windows[id];
      if (!w) return;
      const ctr = el('div', { class: 'nb-srow-ctrl' });

      if (w.edgeDocked) {
        ctr.appendChild(el('span', { class: 'nb-panel-lock-tag' }, 'على الحافة'));
      } else if (w.kind === 'react' && !w.available && !w.open) {
        ctr.appendChild(el('span', { class: 'nb-panel-muted-tag' }, 'متاح بالحصة'));
      }

      const pin = el(
        'button',
        {
          type: 'button',
          class: 'nb-ibtn sm' + (w.pinned ? ' on' : ''),
          'data-tip': 'قفل الموضع والحجم'
        },
        ic('pin', 15)
      );
      pin.onclick = () => togglePin(w.id);

      const edgeBtn = el(
        'button',
        {
          type: 'button',
          class: 'nb-ibtn sm' + (w.edgeDocked ? ' on' : ''),
          'data-tip': w.edgeDocked ? 'تثبيت مفتوحة (إلغاء تصغير الحافة)' : 'تصغير للحافة'
        },
        ic(w.edgeDocked ? 'panelRestore' : 'panelEdge', 15)
      );
      edgeBtn.onclick = () => {
        windowManager.toggleEdgeDock(w.id);
      };

      const rs = el(
        'button',
        { type: 'button', class: 'nb-ibtn sm', 'data-tip': 'إعادة الموضع والحجم' },
        ic('rotate', 15)
      );
      rs.onclick = () => {
        windowManager.updateWindowLayout(w.id, computeDefaultLayout(w.id), {
          immediatePersist: true,
          clearPreset: true
        });
        windowManager.setEdgeExpanded(w.id, false);
        hooks.applyLayout(w.id);
        toast(`تمت إعادة موضع ${w.title}`);
      };

      ctr.append(pin, edgeBtn, rs);

      if (!w.noClose) {
        const lockedHere = studentReadOnlyLocked && (w.id === 'toolbar' || w.id === 'props');
        const unavailableReact = w.kind === 'react' && !w.available && !w.open;
        if (lockedHere) {
          ctr.appendChild(el('span', { class: 'nb-panel-lock-tag' }, 'وضع القراءة فقط'));
        }
        const sw = switchEl(lockedHere ? false : w.open, (v) => {
          windowManager.setWindowOpen(w.id, v);
        });
        if (lockedHere || unavailableReact) {
          const inp = sw.querySelector<HTMLInputElement>('input');
          if (inp) inp.disabled = true;
          sw.style.opacity = '.45';
          sw.style.pointerEvents = 'none';
        }
        ctr.appendChild(sw);
      }

      c.appendChild(setRow(w.icon, w.title, w.desc || w.id, ctr));
    });

    if (mb && prevScroll > 0) mb.scrollTop = prevScroll;
  };

  renderPanelRows();
  const unsub = windowManager.subscribe(() => {
    if (!c.isConnected) {
      unsub();
      return;
    }
    renderPanelRows();
  });
}

function tabTools(c: HTMLElement): void {
  c.appendChild(
    el(
      'p',
      { class: 'nb-note' },
      ic('info', 14) +
        '<span>اسحب الأدوات لإعادة ترتيبها، فعّل أو أخفِ أي أداة، وانقر على خانة الاختصار ثم اضغط أي تركيبة مفاتيح لتعيين اختصار مخصص (Backspace للحذف).</span>'
    )
  );
  c.appendChild(
    setRow(
      'keyboard',
      'إظهار تلميحات الاختصارات على الأزرار',
      '',
      switchEl(uiPrefs.keyHints, (v) => {
        uiPrefs.keyHints = v;
        saveUi();
        hooks.rebuild('toolbar');
      })
    )
  );
  const ul = el('ul', { class: 'nb-toollist' });
  let dragIdx: number | null = null;
  const render = () => {
    ul.innerHTML = '';
    toolCfg.forEach((cfg, idx) => {
      if (isStudentRole() && !isToolAllowed(cfg.id)) return;
      const def = toolDef(cfg.id);
      if (!def) return;
      const li = el(
        'li',
        { draggable: 'true' },
        `<span class="grip">${ic('grip', 15)}</span><span class="tic">${ic(def.icon, 16)}</span><span class="tnm">${def.name}</span>`
      );
      const key = el('input', { class: 'nb-key', readonly: 'readonly', value: keyLabel(toolKey(cfg)), placeholder: 'اختصار' });
      key.onkeydown = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
        if (e.key === 'Backspace' || e.key === 'Delete') cfg.key = '';
        else if (e.key === 'Escape') {
          key.blur();
          return;
        } else {
          const combo = comboFromEvent(e);
          toolCfg.forEach((o) => {
            if (o !== cfg && toolKey(o) === combo) o.key = '';
          });
          cfg.key = combo;
        }
        saveTools();
        hooks.rebuild('toolbar');
        render();
      };
      li.appendChild(key);
      li.appendChild(
        switchEl(!cfg.hidden, (v) => {
          cfg.hidden = !v;
          saveTools();
          hooks.rebuild('toolbar');
        })
      );
      li.addEventListener('dragstart', (e) => {
        dragIdx = idx;
        li.classList.add('ghost');
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      });
      li.addEventListener('dragend', () => li.classList.remove('ghost'));
      li.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        li.classList.add('over');
      });
      li.addEventListener('dragleave', () => li.classList.remove('over'));
      li.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        li.classList.remove('over');
        if (dragIdx === null || dragIdx === idx) return;
        const [m] = toolCfg.splice(dragIdx, 1);
        toolCfg.splice(idx, 0, m);
        dragIdx = null;
        saveTools();
        hooks.rebuild('toolbar');
        render();
      });
      ul.appendChild(li);
    });
  };
  render();
  c.appendChild(ul);
}

function tabCanvas(c: HTMLElement): void {
  c.appendChild(
    setRow(
      'grid',
      'الشبكة النقطية',
      'خلفية نقطية تتحرك مع السبورة',
      switchEl(uiPrefs.grid, (v) => {
        uiPrefs.grid = v;
        saveUi();
        applyBg();
        syncGrid(lastAppState);
        hooks.refreshStatus();
      })
    )
  );
  const sz = el('div', { class: 'nb-srow-ctrl' });
  const rng = el('input', { type: 'range', min: '12', max: '64', step: '4', value: uiPrefs.gridSize, style: 'accent-color:var(--accent);width:140px' });
  const out = el('output', { style: 'font:600 11px system-ui;color:var(--dim);width:36px' }, uiPrefs.gridSize + 'px');
  rng.oninput = () => {
    uiPrefs.gridSize = +rng.value;
    out.textContent = rng.value + 'px';
    saveUi();
    syncGrid(lastAppState);
  };
  sz.append(out, rng);
  c.appendChild(setRow('scan', 'حجم الشبكة', '', sz));
  if (!(isStudentRole() && lastAppState?.viewModeEnabled)) {
    const snapOn = api ? !!api.getAppState().objectsSnapModeEnabled : true;
    c.appendChild(
      setRow(
        'magnet',
        'الالتصاق بالعناصر (Snap to objects)',
        'محاذاة ذكية أثناء التحريك والرسم',
        switchEl(snapOn, (v) => api && api.updateScene({ appState: { objectsSnapModeEnabled: v } }))
      )
    );
  }
  const mkColor = (val: string, cb: (v: string) => void) => {
    const i = el('input', { type: 'color', class: 'nb-colorbtn', value: val });
    i.oninput = () => cb(i.value);
    return i;
  };
  c.appendChild(
    setRow(
      'bucket',
      'لون الخلفية',
      '',
      mkColor(uiPrefs.bg, (v) => {
        uiPrefs.bg = v;
        saveUi();
        applyBg();
      })
    )
  );
  c.appendChild(
    setRow(
      'palette',
      'لون نقاط الشبكة',
      '',
      mkColor(uiPrefs.dot, (v) => {
        uiPrefs.dot = v;
        saveUi();
        applyBg();
      })
    )
  );
  if (!isStudentRole()) {
    c.appendChild(el('div', { class: 'nb-label', style: 'margin-top:16px' }, 'حركة الحدود — Border Dynamics'));
    c.appendChild(
      setRow(
        'pulse',
        'تشغيل حركات الحدود',
        'إيقاف مؤقت لجميع الحركات على السبورة دون حذف إعداداتها',
        switchEl(!uiPrefs.animPaused, (v) => {
          if (uiPrefs.animPaused === v) hooks.toggleAllAnim();
        })
      )
    );
    const rsb = el('button', { class: 'nb-btn' }, ic('orient', 15) + '<span>مزامنة</span>');
    rsb.onclick = () => {
      hooks.animResync();
      toast('تمت مزامنة إيقاع كل الحركات', 'ok');
    };
    c.appendChild(setRow('orient', 'مزامنة إيقاع الحركات', 'إعادة تشغيل كل الحركات من نفس اللحظة', rsb));
  }
}

function tabEngine(c: HTMLElement): void {
  c.appendChild(
    el(
      'p',
      { class: 'nb-note' },
      ic('info', 14) +
        '<span>تحكم في عناصر واجهة Excalidraw الأصلية. لوحة «الخصائص» في Nagy Space تحتوي على كل خصائص العنصر الأصلية وأكثر، لذا اللوحة الأصلية مخفية افتراضياً.</span>'
    )
  );
  ([
    ['toolbar', 'شريط أدوات Excalidraw العلوي', 'shapes', 'مكرر مع شريط أدوات Nagy Space'],
    ['props', 'لوحة خصائص العنصر الأصلية', 'sliders', 'مُستبدلة بلوحة «الخصائص»'],
    ['footer', 'شريط التكبير والتراجع السفلي', 'zoomIn', '']
  ] as ['toolbar' | 'props' | 'footer', string, string, string][]).forEach(([k, l, i, d]) =>
    c.appendChild(
      setRow(
        i,
        l,
        d,
        switchEl(uiPrefs.defUI[k] !== false, (v) => {
          uiPrefs.defUI[k] = v;
          saveUi();
          hooks.applyDefUI();
        })
      )
    )
  );
}

function tabRecording(c: HTMLElement): void {
  const prefs = getRecordingPrefs();
  const support = detectMp4EngineSupport();

  c.appendChild(
    el(
      'p',
      { class: 'nb-note' },
      ic('info', 14) +
        `<span>يتم تسجيل الفيديو محلياً بالكامل داخل المتصفح وتنزيله كملف <b>.mp4</b> دون رفع أي بيانات. محرك الترميز الحالي: <b>${esc(support.label)}</b></span>`
    )
  );

  c.appendChild(
    setRow(
      'screenShare',
      'مصدر التسجيل',
      'كامل عرض المعلم (التبويب بكل ما يظهر فيه مع تحويل تلقائي للتركيب المباشر عند الحاجة)',
      segEl(
        [
          { v: 'full' as const, text: 'كامل عرض المعلم' },
          { v: 'board' as const, text: 'التركيب المباشر' }
        ],
        prefs.captureSource,
        (v) => {
          prefs.captureSource = v;
          saveRecordingPrefs(prefs);
        },
        'nb-seg-auto'
      )
    )
  );

  c.appendChild(
    setRow(
      'video',
      'التقاط الكاميرا ومشاركة الشاشة والشات',
      'تضمين نافذة الكاميرا ومشاركة الشاشة والشات العائمة داخل الفيديو',
      switchEl(prefs.includeFloatingWindows, (v) => {
        prefs.includeFloatingWindows = v;
        saveRecordingPrefs(prefs);
      })
    )
  );

  c.appendChild(
    setRow(
      'globe',
      'التقاط نوافذ تضمين الويب و Markdown',
      'تضمين نوافذ المواقع المدمجة ومستندات Markdown و HTML والرسوم فوقها',
      switchEl(prefs.includeEmbeds, (v) => {
        prefs.includeEmbeds = v;
        saveRecordingPrefs(prefs);
      })
    )
  );

  c.appendChild(
    setRow(
      'mic',
      'تسجيل الصوت والميكروفون',
      'دمج صوت الميكروفون وصوت الغرفة أو الشاشة المشتركة تلقائياً مع الفيديو',
      switchEl(prefs.includeMic, (v) => {
        prefs.includeMic = v;
        saveRecordingPrefs(prefs);
      })
    )
  );

  c.appendChild(
    setRow(
      'maximize',
      'دقة الفيديو',
      'تحديد أبعاد ملف MP4 الناتج',
      segEl(
        [
          { v: '720p' as const, text: '720p' },
          { v: '1080p' as const, text: '1080p' },
          { v: 'native' as const, text: 'الأصلية' }
        ],
        prefs.resolution,
        (v) => {
          prefs.resolution = v;
          saveRecordingPrefs(prefs);
        },
        'nb-seg-auto'
      )
    )
  );

  c.appendChild(
    setRow(
      'film',
      'معدل الإطارات (FPS)',
      'سلاسة الحركة في الفيديو المسجل',
      segEl(
        [
          { v: 24 as const, text: '24' },
          { v: 30 as const, text: '30' },
          { v: 60 as const, text: '60' }
        ],
        prefs.fps,
        (v) => {
          prefs.fps = v;
          saveRecordingPrefs(prefs);
        },
        'nb-seg-auto'
      )
    )
  );

  c.appendChild(
    setRow(
      'sliders',
      'جودة الضغط (Bitrate)',
      'قياسية 3 Mbps · عالية 6 Mbps · فائقة 10 Mbps',
      segEl(
        [
          { v: 'standard' as const, text: 'قياسية' },
          { v: 'high' as const, text: 'عالية' },
          { v: 'ultra' as const, text: 'فائقة' }
        ],
        prefs.quality,
        (v) => {
          prefs.quality = v;
          saveRecordingPrefs(prefs);
        },
        'nb-seg-auto'
      )
    )
  );

  c.appendChild(
    setRow(
      'grid',
      'تضمين الشبكة النقطية',
      'إظهار خلفية النقاط داخل الفيديو المسجل',
      switchEl(prefs.includeGrid, (v) => {
        prefs.includeGrid = v;
        saveRecordingPrefs(prefs);
      })
    )
  );

  c.appendChild(
    setRow(
      'pointer',
      'إظهار مؤشر الفأرة',
      'عرض نقطة متابعة لموضع المؤشر أثناء الشرح على السبورة',
      switchEl(prefs.showCursor, (v) => {
        prefs.showCursor = v;
        saveRecordingPrefs(prefs);
      })
    )
  );

  const resetBtn = el('button', { class: 'nb-btn' }, ic('rotate', 15) + '<span>استعادة الافتراضي</span>');
  resetBtn.onclick = () => {
    saveRecordingPrefs({ ...RECORDING_DEFAULTS });
    const host = c.parentElement?.parentElement;
    if (host) renderSettingsTabs(host, 'recording');
    toast('تمت استعادة إعدادات التسجيل الافتراضية', 'ok');
  };
  c.appendChild(setRow('rotate', 'إعادة ضبط إعدادات التسجيل', 'إرجاع جميع خيارات الفيديو إلى القيم الافتراضية', resetBtn));
}

function tabGeneral(c: HTMLElement): void {
  // Personal Gemini API Key Section
  const savedKey = getPersonalGeminiKey();
  const keyCard = el('div', { class: 'nb-apikey-card' });

  const keyHead = el('div', { class: 'nb-apikey-head' });
  const keyTitle = el(
    'div',
    { class: 'nb-apikey-title' },
    `${ic('sparkle', 16)}<b>مفاتيح Gemini لسيجما (Σ)</b>`
  );
  const statusBadge = el(
    'span',
    { class: 'nb-apikey-badge' + (savedKey ? ' ok' : '') },
    savedKey ? 'مفتاح محلي مُفعّل' : 'مفاتيح التجربة ثم مفاتيحك'
  );
  keyHead.append(keyTitle, statusBadge);

  const keyRow = el('div', { class: 'nb-apikey-row' });
  const keyInput = el('input', {
    type: 'password',
    class: 'nb-apikey-input',
    value: savedKey,
    placeholder: 'AIzaSy... (اختياري — الأفضل تضيف مفاتيحك من الإعدادات ← مفاتيح سيجما Σ)',
    autocomplete: 'off',
    spellcheck: 'false'
  }) as HTMLInputElement;

  const eyeBtn = el(
    'button',
    { type: 'button', class: 'nb-ibtn sm', 'data-tip': 'إظهار / إخفاء المفتاح' },
    ic('eye', 15)
  );
  eyeBtn.onclick = () => {
    const show = keyInput.type === 'password';
    keyInput.type = show ? 'text' : 'password';
    eyeBtn.innerHTML = ic(show ? 'eyeOff' : 'eye', 15);
  };

  const saveBtn = el('button', { type: 'button', class: 'nb-btn primary' }, ic('check', 14) + '<span>حفظ</span>');
  const testBtn = el('button', { type: 'button', class: 'nb-btn' }, ic('pulse', 14) + '<span>اختبار</span>');
  const clearBtn = el('button', { type: 'button', class: 'nb-btn danger' }, ic('trash', 14) + '<span>مسح</span>');

  const feedback = el('div', { class: 'nb-apikey-fb', style: 'display:none' });
  const setStatus = (hasKey: boolean) => {
    statusBadge.textContent = hasKey ? 'مفتاح محلي مُفعّل' : 'مفاتيح التجربة ثم مفاتيحك';
    statusBadge.classList.toggle('ok', hasKey);
  };
  const showFeedback = (msg: string, kind: 'ok' | 'err') => {
    feedback.textContent = msg;
    feedback.className = 'nb-apikey-fb ' + kind;
    feedback.style.display = 'block';
  };

  saveBtn.onclick = () => {
    const val = keyInput.value.trim();
    setPersonalGeminiKey(val);
    setStatus(!!val);
    if (val) {
      showFeedback('تم حفظ المفتاح محليًا في متصفحك. للحفظ المشفر على حسابك واستخدامه من أي جهاز، ضيفه من «الإعدادات ← مفاتيح سيجما Σ».', 'ok');
      toast('تم حفظ مفتاح Gemini API', 'ok');
    } else {
      showFeedback('تم تفريغ المفتاح الشخصي وسيُستخدم مفتاح الخادم الافتراضي.', 'ok');
      toast('تم استخدام المفتاح الافتراضي');
    }
  };

  testBtn.onclick = async () => {
    const val = keyInput.value.trim();
    if (!val) {
      showFeedback('أدخل مفتاح Gemini API أولاً لاختباره.', 'err');
      return;
    }
    testBtn.setAttribute('disabled', 'true');
    const prevHtml = testBtn.innerHTML;
    testBtn.innerHTML = ic('loader', 14) + '<span>جارٍ الاختبار…</span>';
    try {
      const res = await testPersonalGeminiKey(val);
      if (res.ok) {
        setPersonalGeminiKey(val);
        setStatus(true);
        showFeedback('المفتاح صالح ويعمل بنجاح مع خادم ذكاء Gemini!', 'ok');
        toast('تم التحقق من صلاحية المفتاح وحفظه', 'ok');
      } else {
        showFeedback(res.error || 'المفتاح غير صالح.', 'err');
      }
    } finally {
      testBtn.removeAttribute('disabled');
      testBtn.innerHTML = prevHtml;
    }
  };

  clearBtn.onclick = () => {
    keyInput.value = '';
    setPersonalGeminiKey('');
    setStatus(false);
    showFeedback('تم مسح المفتاح الشخصي من المتصفح.', 'ok');
    toast('تم مسح مفتاح Gemini الشخصي');
  };

  keyRow.append(keyInput, eyeBtn, saveBtn, testBtn, clearBtn);

  const guide = el('div', { class: 'nb-apikey-guide' });
  guide.innerHTML =
    `<div class="nb-apikey-guide-h">${ic('info', 14)}<b>طريقة الحصول على مفتاح Gemini API مجاناً:</b></div>` +
    `<ol>` +
    `<li>افتح صفحة <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Google AI Studio — API Keys</a> وسجّل الدخول بحساب Google.</li>` +
    `<li>اضغط على زر <b>Create API key</b> ثم اختر مشروعاً أو أنشئ مشروعاً جديداً.</li>` +
    `<li>انسخ المفتاح الذي يبدأ بـ <code>AIza...</code> والصقه في المربع أعلاه ثم اضغط <b>حفظ</b> أو <b>اختبار</b>.</li>` +
    `</ol>` +
    `<div class="nb-apikey-priv">${ic('shield', 13)}<span>الأفضل: ضيف مفاتيحك من «الإعدادات ← مفاتيح سيجما Σ» عشان تتحفظ مشفرة على حسابك وتشتغل من أي جهاز وتتبدل تلقائيًا لما حصتها تخلص. المفتاح هنا محلي في متصفحك بس.</span></div>`;

  keyCard.append(keyHead, keyRow, feedback, guide);
  c.appendChild(keyCard);

  const b1 = el('button', { class: 'nb-btn' }, ic('layout', 15) + '<span>إعادة التعيين</span>');
  b1.onclick = () => {
    resetRoomLayout();
    hooks.applyAllLayouts();
    clearAllFloatingWinLayouts();
    toast('تمت إعادة تخطيط اللوحات', 'ok');
  };
  c.appendChild(setRow('layout', 'تخطيط اللوحات', 'إعادة كل اللوحات إلى أماكنها وأحجامها الافتراضية', b1));
  const b2 = el('button', { class: 'nb-btn danger' }, ic('rotate', 15) + '<span>إعادة ضبط شاملة</span>');
  b2.onclick = () => {
    resetRoomLayout();
    clearAllFloatingWinLayouts();
    setToolCfg(TOOL_DEFS.map((t) => ({ id: t.id, hidden: false, key: null })));
    saveTools();
    const keep = { fileName: uiPrefs.fileName, recent: uiPrefs.recent, propsMigrated: true, defaultLayoutV2: true };
    setUiPrefs(Object.assign(JSON.parse(JSON.stringify(UI_DEFAULTS)), keep));
    document.documentElement.style.setProperty('--nb-laser-color', UI_DEFAULTS.laserColor);
    saveUi();
    applyFonts(true);
    PANEL_DEFS.forEach((d) => {
      hooks.applyLayout(d.id);
      hooks.rebuild(d.id);
    });
    hooks.applyPanelVisibility();
    hooks.applyDefUI();
    applyBg();
    syncGrid(lastAppState);
    nbCloseModal();
    toast('تمت إعادة ضبط الواجهة بالكامل', 'ok');
  };
  c.appendChild(setRow('settings', 'إعادة ضبط الواجهة', 'اللوحات، الأدوات، الاختصارات، الخطوط والألوان', b2));

  c.appendChild(
    el(
      'p',
      { class: 'nb-note', style: 'margin-top:16px' },
      ic('logo', 14) + '<span>Nagy Space · مبني على محرك Excalidraw · يُحفظ تخطيط الواجهة في localStorage والمشهد في IndexedDB تلقائياً.</span>'
    )
  );
}

function tabFonts(c: HTMLElement): void {
  const render = () => {
    const mb = $('#nb-modal-body');
    const sc = mb ? mb.scrollTop : 0;
    c.innerHTML = '';
    tabFonts(c);
    if (mb) mb.scrollTop = sc;
  };
  c.appendChild(
    el(
      'p',
      { class: 'nb-note' },
      ic('info', 14) +
        '<span>يحتوي المحرك على ثلاثة أنماط خطوط (يدوي، عادي، كود). اربط كل نمط بخط عربي مختلف لتستخدم حتى ثلاثة خطوط في نفس السبورة، ثم بدّل بينها من لوحة «الخصائص» ← النص.</span>'
    )
  );

  const tg = el('div', { class: 'nb-srow-ctrl' });
  tg.appendChild(
    segEl(
      [
        { v: 'all' as const, text: 'الكل' },
        { v: 1, text: 'يدوي' },
        { v: 2, text: 'عادي' },
        { v: 3, text: 'كود' }
      ],
      uiPrefs.fontTarget,
      (v) => {
        uiPrefs.fontTarget = v;
        saveUi();
        hooks.rebuild('fonts');
        render();
      },
      'nb-seg-auto'
    )
  );
  c.appendChild(setRow('scan', 'تطبيق الاختيار على', 'النمط الذي يتغير عند النقر على خط من المعرض', tg));
  const pv = el('div', { class: 'nb-url', style: 'width:100%;margin:4px 0 10px' }, ic('edit', 15));
  const pin = el('input', {
    value: uiPrefs.previewText || '',
    placeholder: 'اكتب نص المعاينة هنا…',
    style: 'direction:rtl;unicode-bidi:plaintext;font-family:var(--font)'
  });
  pv.appendChild(pin);
  c.appendChild(pv);

  const grid = el('div', { class: 'nb-fgrid' });
  const curName = fontForTarget(uiPrefs.fontTarget);
  ([['', 'Default', 'المحرك']] as [string, string, string][])
    .concat(FONTS.map((f) => [f, f, FONT_META[f] || '']))
    .forEach(([v, name, tag]) => {
      const on = v === curName;
      const card = el(
        'button',
        { class: 'nb-fcard' + (on ? ' on' : '') },
        `<div class="fh"><span class="fn">${esc(name)}</span><span class="ft">${esc(tag)}</span>${on ? `<span class="ck">${ic('check', 14)}</span>` : ''}</div>` +
          `<div class="fp" style="font-family:${v ? `'${v}',` : ''}var(--font)">${esc(uiPrefs.previewText || 'أبجد هوز')}</div>`
      );
      card.onclick = () => {
        setFont(v, uiPrefs.fontTarget);
        render();
      };
      grid.appendChild(card);
    });
  pin.oninput = () => {
    uiPrefs.previewText = pin.value;
    saveUi();
    grid.querySelectorAll('.fp').forEach((x) => (x.textContent = pin.value || 'أبجد هوز'));
    hooks.rebuild('fonts');
  };
  c.appendChild(grid);

  c.appendChild(el('div', { class: 'nb-label', style: 'margin-top:16px' }, 'ربط أنماط المحرك بالخطوط'));
  SLOTS.forEach((sl) => {
    const sel = el('select', { class: 'nb-select' });
    sel.innerHTML =
      `<option value="">${sl.def} (افتراضي)</option>` +
      FONTS.map((f) => `<option value="${f}" ${uiPrefs.fontMap[sl.id] === f ? 'selected' : ''}>${f} — ${FONT_META[f] || ''}</option>`).join('');
    sel.onchange = () => {
      setFont(sel.value, sl.id);
      render();
    };
    const sample = el('span', { class: 'nb-slot-prev', style: `font-family:'${sl.fam}',var(--font)` }, 'أبجد Aa');
    const ctrl = el('div', { class: 'nb-srow-ctrl' });
    ctrl.append(sample, sel);
    c.appendChild(setRow(sl.icon, 'نمط ' + sl.name, sl.desc, ctrl));
  });

  c.appendChild(el('div', { class: 'nb-label', style: 'margin-top:16px' }, 'خيارات النص'));
  c.appendChild(
    setRow(
      'globe',
      'تطبيق على الحروف العربية فقط',
      'تبقى الحروف اللاتينية بخط المحرك الأصلي',
      switchEl(uiPrefs.arabicOnly, (v) => {
        uiPrefs.arabicOnly = v;
        saveUi();
        applyFonts();
      })
    )
  );
  c.appendChild(
    setRow(
      'alignTextRight',
      'محاذاة تلقائية لليمين للنص العربي',
      'تُطبق مرة واحدة على النصوص العربية الجديدة',
      switchEl(uiPrefs.autoRtl, (v) => {
        uiPrefs.autoRtl = v;
        saveUi();
      })
    )
  );
  const s = api ? api.getAppState() : ({} as any);
  const sz = el('div', { class: 'nb-srow-ctrl' });
  const rng = el('input', { type: 'range', min: '8', max: '96', step: '1', value: s.currentItemFontSize || 20, style: 'accent-color:var(--accent);width:140px' });
  const out = el('output', { style: 'font:600 11px system-ui;color:var(--dim);width:36px' }, (s.currentItemFontSize || 20) + 'px');
  rng.oninput = () => {
    out.textContent = rng.value + 'px';
    if (api) api.updateScene({ appState: { currentItemFontSize: +rng.value } });
  };
  sz.append(out, rng);
  c.appendChild(setRow('type', 'حجم الخط الافتراضي', 'للنصوص الجديدة', sz));
  c.appendChild(
    setRow(
      'pencil',
      'النمط الافتراضي للنصوص الجديدة',
      '',
      segEl(
        SLOTS.map((sl) => ({ v: sl.id, text: sl.name })),
        s.currentItemFontFamily,
        (v) => api && api.updateScene({ appState: { currentItemFontFamily: v } }),
        'nb-seg-auto'
      )
    )
  );
  const rb = el('button', { class: 'nb-btn' }, ic('rotate', 15) + '<span>استعادة</span>');
  rb.onclick = () => {
    setFont('', 'all');
    render();
  };
  c.appendChild(setRow('rotate', 'استعادة خطوط المحرك الأصلية', 'إلغاء ربط كل الأنماط بالخطوط العربية', rb));
}

export function renderSettingsTabs(host: HTMLElement, initialTab = 'panels'): void {
  host.innerHTML = '';
  const wrap = el('div', { class: 'nb-settings' });
  const nav = el('nav', { class: 'nb-tabs' });
  const content = el('div');
  const isStudent = isStudentRole();
  const TABS = [
    ['panels', 'اللوحات', 'layout'],
    ['tools', 'الأدوات', 'shapes'],
    ...(!isStudent ? [['fonts', 'الخطوط', 'type']] : []),
    ['canvas', 'السبورة', 'grid'],
    ['recording', 'التسجيل', 'film'],
    ...(!isStudent ? [['engine', 'المحرك', 'sliders']] : []),
    ['general', 'عام', 'settings']
  ];
  const R: Record<string, (c: HTMLElement) => void> = {
    panels: tabPanels,
    tools: tabTools,
    fonts: tabFonts,
    canvas: tabCanvas,
    recording: tabRecording,
    engine: tabEngine,
    general: tabGeneral
  };
  const render = (t: string) => {
    nav.querySelectorAll<HTMLElement>('button').forEach((b) => b.classList.toggle('on', b.dataset.t === t));
    content.innerHTML = '';
    (R[t] || tabPanels)(content);
  };
  TABS.forEach(([k, l, i]) => {
    const b = el('button', { 'data-t': k }, ic(i, 15) + `<span>${l}</span>`);
    b.onclick = () => render(k);
    nav.appendChild(b);
  });
  wrap.append(nav, content);
  host.appendChild(wrap);
  render(initialTab || 'panels');
}

export function openSettings(tab?: string): void {
  const host = el('div');
  renderSettingsTabs(host, tab || 'panels');
  nbModal('تخصيص الواجهة', 'sliders', host, [{ label: 'تم', icon: 'check', cls: 'primary', onClick: nbCloseModal }]);
}
