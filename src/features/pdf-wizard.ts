import { el, esc, nbCloseModal, nbModal, progress, progressDone, toast, uid } from '../core/dom';
import { ic } from '../core/icons';
import { addElements, newEl, viewCenter } from '../core/scene';
import { api } from '../core/state';

export async function handlePdfFile(file: File, pt?: { x: number; y: number }): Promise<void> {
  progress('جارِ قراءة ملف PDF…', null);
  let rawBuffer: ArrayBuffer;
  let pdf: any;
  try {
    rawBuffer = await file.arrayBuffer();
    pdf = await window.pdfjsLib.getDocument({ data: rawBuffer.slice(0) }).promise;
  } catch {
    progressDone();
    toast('تعذرت قراءة ملف PDF', 'err');
    return;
  }
  progressDone();
  const selected = new Set<number>(Array.from({ length: pdf.numPages }, (_, i) => i + 1));
  let quality = 2;
  let format: 'webp' | 'jpeg' | 'png' = 'webp';
  let alive = true;
  let keepPdfDoc = false;

  const wrap = el('div');
  const bar = el('div', { class: 'nb-pdf-bar' });
  const info = el('div', { class: 'info' });
  const qSeg = el('div', { class: 'nb-seg', style: 'width:205px' });
  ([
    [1.5, 'قياسية'],
    [2, 'عالية'],
    [3, 'فائقة']
  ] as [number, string][]).forEach(([q, l]) => {
    const b = el('button', { class: q === quality ? 'on' : '' }, l + ' ' + q + 'x');
    b.onclick = () => {
      quality = q;
      qSeg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
    };
    qSeg.appendChild(b);
  });
  const fSeg = el('div', { class: 'nb-seg', style: 'width:165px' });
  ([
    ['webp', 'WebP خفيف'],
    ['jpeg', 'JPEG'],
    ['png', 'PNG']
  ] as ['webp' | 'jpeg' | 'png', string][]).forEach(([f, l]) => {
    const b = el(
      'button',
      { class: f === format ? 'on' : '', 'data-tip': f === 'png' ? 'دقة غير مضغوطة للرسومات' : 'حجم ملف أصغر' },
      l
    );
    b.onclick = () => {
      format = f;
      fSeg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
    };
    fSeg.appendChild(b);
  });
  const allB = el('button', { class: 'nb-btn' }, ic('check', 14) + '<span>الكل</span>');
  const noneB = el('button', { class: 'nb-btn' }, ic('x', 14) + '<span>لا شيء</span>');
  bar.append(info, qSeg, fSeg, allB, noneB);

  const openViewerNow = async () => {
    keepPdfDoc = true;
    alive = false;
    nbCloseModal();
    const { createPdfViewerBlock } = await import('./pdf-viewer');
    await createPdfViewerBlock(file, rawBuffer, pdf, pt);
  };

  const viewerBanner = el(
    'div',
    { class: 'nb-pdf-viewer-banner' },
    `<div class="nb-pdf-vb-txt">${ic('eye', 16)}<div><b>تشغيل داخل عارض PDF التفاعلي</b><small>تصفح جميع الصفحات داخل السبورة، ارسم فوقها مباشرة، وصدّر أي صفحة مفتوحة كصورة بضغطة واحدة.</small></div></div>`
  );
  const viewerQuickBtn = el(
    'button',
    { type: 'button', class: 'nb-btn primary' },
    ic('fileText', 14) + '<span>فتح في عارض PDF</span>'
  );
  viewerQuickBtn.onclick = () => void openViewerNow();
  viewerBanner.appendChild(viewerQuickBtn);

  const grid = el('div', { class: 'nb-pdf-grid' });
  wrap.append(viewerBanner, bar, grid);
  const refresh = () => {
    info.innerHTML = ic('fileText', 15) + `<span>${esc(file.name)} — ${pdf.numPages} صفحة · المحدد ${selected.size}</span>`;
  };
  refresh();

  const cards: HTMLDivElement[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const card = el(
      'div',
      { class: 'nb-pdf-pg on' },
      `<div class="ld">${ic('loader', 18)}</div><div class="tag">${p}</div><div class="chk">${ic('check', 13)}</div>`
    );
    card.onclick = () => {
      selected.has(p) ? selected.delete(p) : selected.add(p);
      card.classList.toggle('on', selected.has(p));
      refresh();
    };
    grid.appendChild(card);
    cards.push(card);
  }
  allB.onclick = () => {
    cards.forEach((c, i) => {
      selected.add(i + 1);
      c.classList.add('on');
    });
    refresh();
  };
  noneB.onclick = () => {
    selected.clear();
    cards.forEach((c) => c.classList.remove('on'));
    refresh();
  };

  nbModal(
    'معالج PDF — عارض تفاعلي أو تحويل إلى صور',
    'fileText',
    wrap,
    [
      {
        label: 'فتح في عارض PDF',
        icon: 'eye',
        cls: 'primary',
        onClick: () => void openViewerNow()
      },
      {
        label: 'تحويل الصفحات لصور',
        icon: 'sparkle',
        onClick: async () => {
          if (!selected.size) return toast('اختر صفحة واحدة على الأقل', 'err');
          const pages = [...selected].sort((a, b) => a - b);
          keepPdfDoc = true;
          nbCloseModal();
          await convertPdfPages(pdf, pages, quality, pt, format);
        }
      },
      { label: 'إلغاء', onClick: nbCloseModal }
    ],
    {
      onClose: () => {
        alive = false;
        if (!keepPdfDoc) {
          try {
            pdf.destroy();
          } catch {}
        }
      }
    }
  );

  for (let p = 1; p <= pdf.numPages && alive; p++) {
    try {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 160 / page.getViewport({ scale: 1 }).width });
      const cv = document.createElement('canvas');
      cv.width = vp.width;
      cv.height = vp.height;
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
      page.cleanup && page.cleanup();
      const ld = cards[p - 1].querySelector('.ld');
      if (ld) ld.remove();
      cards[p - 1].insertBefore(cv, cards[p - 1].firstChild);
    } catch {}
  }
}

export async function convertPdfPages(
  pdf: any,
  pages: number[],
  quality: number,
  pt?: { x: number; y: number },
  format: 'webp' | 'jpeg' | 'png' = 'webp'
): Promise<void> {
  const W = 860;
  const GAP = 48;
  const start = pt || viewCenter(W, 400);
  let y = start.y;
  const files: any[] = [];
  const els: any[] = [];
  const mime = format === 'png' ? 'image/png' : format === 'jpeg' ? 'image/jpeg' : 'image/webp';
  try {
    for (let i = 0; i < pages.length; i++) {
      progress(`تحويل الصفحة ${pages[i]} (${i + 1} من ${pages.length})`, i / pages.length);
      const page = await pdf.getPage(pages[i]);
      const vp = page.getViewport({ scale: quality });
      const cv = document.createElement('canvas');
      cv.width = Math.floor(vp.width);
      cv.height = Math.floor(vp.height);
      const ctx = cv.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      page.cleanup && page.cleanup();
      const fileId = uid();
      const dataURL = format === 'png' ? cv.toDataURL('image/png') : cv.toDataURL(mime, 0.86);
      files.push({ id: fileId, dataURL, mimeType: mime, created: Date.now() });
      const hh = W * (vp.height / vp.width);
      els.push(newEl({ type: 'image', fileId, status: 'saved', scale: [1, 1], x: start.x, y, width: W, height: hh, strokeColor: 'transparent' }));
      y += hh + GAP;
    }
    progress('إدراج الصفحات…', 1);
    api?.addFiles(files);
    addElements(els, true);
    toast(`تم إدراج ${pages.length} صفحة بنجاح — ارسم فوقها بحرية`, 'ok');
  } catch {
    toast('تعذر تحويل صفحات PDF', 'err');
  } finally {
    progressDone();
    try {
      await pdf.destroy();
    } catch {}
  }
}
