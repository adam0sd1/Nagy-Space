import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '../core/dom';
import { ROOM_LAYOUT, ROOM_LAYOUT_RESET_EVENT, readRoomLayout, writeRoomLayout } from '../core/room-layout';
import { ic } from '../core/icons';
import { openPanelOverflowMenu, startUnifiedDrag, startUnifiedResize } from '../core/panel-interaction';
import {
  computeDefaultLayout,
  resolveRectWithAnchorAndClamp,
  useWindowManager,
  useWindowState,
  windowManager
} from '../core/window-manager';

export interface FloatingWindowLayout {
  x: number;
  y: number;
  w: number;
  h: number;
  pinned?: boolean;
  collapsed?: boolean;
}

export interface FloatingWindowProps {
  id: string;
  title: string;
  icon: React.ReactNode;
  open: boolean;
  onClose: () => void;
  defaultLayout: FloatingWindowLayout;
  minW?: number;
  minH?: number;
  headerExtra?: React.ReactNode;
  bodyClassName?: string;
  stopKeyboardPropagation?: boolean;
  dockedSide?: boolean;
  children: React.ReactNode;
}

const RESIZE_DIRS = ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'] as const;

export const FloatingWindow: React.FC<FloatingWindowProps> = ({
  id,
  title,
  icon,
  open,
  onClose,
  defaultLayout,
  minW = 240,
  minH = 180,
  headerExtra,
  bodyClassName = '',
  stopKeyboardPropagation = false,
  dockedSide = false,
  children
}) => {
  const win = useWindowState(id);
  const allWindows = useWindowManager((s) => s.windows);
  const activeMobileSheetId = useWindowManager((s) => s.activeMobileSheetId);

  const [sizeText, setSizeText] = useState('');
  // dockedSide panels: docked right by default, draggable into a floating panel.
  const [floatPos, setFloatPos] = useState<{x:number;y:number;w:number;h:number}|null>(()=>{
    if(!dockedSide) return null;
    try{ const v=readRoomLayout(id,'float'); return v?JSON.parse(v):null; }catch{ return null; }
  });
  const [minEdge,setMinEdge]=useState<string|null>(()=>readRoomLayout(id,'min'));
  const [dockW,setDockW]=useState<number|null>(()=>{ const v=readRoomLayout(id,'dockw'); const n=v?Number(v):NaN;
    return Number.isFinite(n)?Math.max(ROOM_LAYOUT.dockMinW,Math.min(ROOM_LAYOUT.dockMaxW,n)):null; });
  const setMinimized=(side:string|null)=>{ setMinEdge(side); writeRoomLayout(id,'min',side); };
  // reset-to-default (per user) restores docked ~320px panel live
  useEffect(()=>{
    if(!dockedSide) return;
    const onReset=()=>{ setFloatPos(null); setMinEdge(null); setDockW(null); };
    window.addEventListener(ROOM_LAYOUT_RESET_EVENT,onReset);
    return ()=>window.removeEventListener(ROOM_LAYOUT_RESET_EVENT,onReset);
  },[dockedSide]);
  const minimizeToNearestEdge=()=>{
    const r=panelRef.current?.getBoundingClientRect();
    if(!r){ setMinimized('right'); return; }
    const d={left:r.left,right:window.innerWidth-r.right,top:r.top,bottom:window.innerHeight-r.bottom};
    const side=(Object.entries(d).sort((a,b)=>a[1]-b[1])[0]?.[0])||'right';
    setMinimized(side); toast('تم تصغير اللوحة لأقرب حافة');
  };
  const persistFloat=(v:{x:number;y:number;w:number;h:number}|null)=>{
    setFloatPos(v);
    writeRoomLayout(id,'float',v?JSON.stringify(v):null);
  };
  const [viewport, setViewport] = useState(() => ({
    vw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    vh: typeof window !== 'undefined' ? window.innerHeight : 800
  }));

  const panelRef = useRef<HTMLElement | null>(null);
  const defaultLayoutRef = useRef(defaultLayout);
  defaultLayoutRef.current = defaultLayout;

  // Register host element & update minW/minH metadata cleanly
  useEffect(() => {
    windowManager.updatePanelMeta(id, { minW, minH });
    return windowManager.registerHostActions(id, {
      getElement: () => panelRef.current
    });
  }, [id, minH, minW]);

  // Keep viewport state synced for responsive clamping & mobile bottom sheet
  useEffect(() => {
    const onResize = () => {
      setViewport({
        vw: window.innerWidth || 1280,
        vh: window.innerHeight || 800
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Focus & sync host open state cleanly
  useEffect(() => {
    windowManager.notifyHostOpenChanged(id, open);
    if (open) {
      windowManager.focusWindow(id);
    }
  }, [id, open]);

  const bringToFront = useCallback(() => {
    windowManager.focusWindow(id);
  }, [id]);

  const isMobile = viewport.vw <= 768;
  const isSheet = isMobile && activeMobileSheetId === id;

  const resolved = resolveRectWithAnchorAndClamp(
    {
      ...win,
      w: win.w ?? defaultLayout.w,
      h: win.h ?? defaultLayout.h,
      minW: minW || win.minW,
      minH: minH || win.minH
    },
    viewport.vw,
    viewport.vh,
    true
  );

  const toggleCollapse = useCallback(() => {
    windowManager.updateWindowLayout(
      id,
      { collapsed: !windowManager.getWindow(id).collapsed },
      { immediatePersist: true, updateAnchor: false }
    );
  }, [id]);

  const toggleEdgeDock = useCallback(() => {
    const docked = windowManager.toggleEdgeDock(id);
    toast(docked ? 'تم تصغير النافذة إلى حافة الشاشة' : 'تم تثبيت النافذة مفتوحة');
  }, [id]);

  const handleOpenOverflow = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    openPanelOverflowMenu(id, e.currentTarget, {
      onToggleCollapse: toggleCollapse,
      onUnedge: () => {
        windowManager.unedgePanel(id);
        toast('تم تثبيت النافذة مفتوحة');
      },
      onDetachTab: () => {
        windowManager.detachFromTabGroup(id, true);
        toast('تم فصل النافذة عن مجموعة التبويبات');
      },
      onReset: () => {
        const fb = defaultLayoutRef.current;
        const base = computeDefaultLayout(id, viewport.vw, viewport.vh);
        windowManager.updateWindowLayout(
          id,
          {
            ...base,
            x: fb.x ?? base.x,
            y: fb.y ?? base.y,
            w: fb.w ?? base.w,
            h: fb.h ?? base.h,
            pinned: false,
            collapsed: false,
            edgeDocked: false
          },
          { immediatePersist: true, clearPreset: true }
        );
        windowManager.setEdgeExpanded(id, false);
        toast('تمت إعادة تعيين موضع النافذة', 'ok');
      }
    });
  };

  const handleStartDrag = (e: React.PointerEvent<HTMLElement>) => {
    const target = e.target as Element | null;
    if (target?.closest('button,input,select,textarea,a')) return;
    if (isSheet || !panelRef.current) return;
    if (dockedSide) {
      const rect = panelRef.current.getBoundingClientRect();
      const start = { px:e.clientX, py:e.clientY, x:rect.left, y:rect.top, w:rect.width, h:rect.height };
      let cur = { x:start.x, y:start.y, w:start.w, h:start.h };
      let moved=false;
      const move=(ev:PointerEvent)=>{
        const dx=ev.clientX-start.px, dy=ev.clientY-start.py;
        if(!moved && Math.hypot(dx,dy)<4) return;
        moved=true;
        cur={...cur,
          x:Math.min(Math.max(0,start.x+dx),Math.max(0,window.innerWidth-80)),
          y:Math.min(Math.max(0,start.y+dy),Math.max(0,window.innerHeight-48))};
        setFloatPos(cur);
      };
      const up=()=>{
        window.removeEventListener('pointermove',move); window.removeEventListener('pointerup',up);
        if(!moved) return;
        // snap back to dock when dropped against the right edge
        if(cur.x+cur.w >= window.innerWidth-28){ persistFloat(null); toast('تم تثبيت اللوحة على اليمين'); }
        else persistFloat(cur);
      };
      window.addEventListener('pointermove',move); window.addEventListener('pointerup',up);
      return;
    }
    startUnifiedDrag({
      panelEl: panelRef.current,
      panelId: id,
      captureEl: e.currentTarget,
      event: e.nativeEvent,
      allowScreenDock: true,
      allowTabDrop: true,
      onFinish: (res) => {
        windowManager.updateWindowLayout(
          id,
          {
            x: res.x,
            y: res.y,
            dock: res.dock,
            edgeSide: res.edgeSide,
            edgeAnchor: res.edgeAnchor
          },
          { immediatePersist: true, clearPreset: true }
        );
      }
    });
  };

  const handleStartResize = (dir: string, e: React.PointerEvent<HTMLDivElement>) => {
    if (isSheet || !panelRef.current) return;
    if (dockedSide && !floatPos && (dir==='w'||dir==='e')) {
      e.preventDefault(); e.stopPropagation();
      const rect=panelRef.current.getBoundingClientRect();
      const maxW=Math.max(ROOM_LAYOUT.dockMinW,Math.min(ROOM_LAYOUT.dockMaxW,window.innerWidth-ROOM_LAYOUT.toolbarW-24));
      const start={px:e.clientX,w:rect.width}; let curW=start.w;
      const move=(ev:PointerEvent)=>{ const dx=ev.clientX-start.px;
        curW=Math.max(ROOM_LAYOUT.dockMinW,Math.min(maxW, dir==='w'?start.w-dx:start.w+dx));
        setDockW(curW); setSizeText(`${Math.round(curW)} × ${Math.round(rect.height)}`); };
      const up=()=>{ window.removeEventListener('pointermove',move); window.removeEventListener('pointerup',up);
        window.removeEventListener('pointercancel',up); setSizeText('');
        writeRoomLayout(id,'dockw',String(Math.round(curW))); };
      window.addEventListener('pointermove',move); window.addEventListener('pointerup',up);
      window.addEventListener('pointercancel',up);
      return;
    }
    if (dockedSide) {
      const rect=panelRef.current.getBoundingClientRect();
      const start={px:e.clientX,py:e.clientY,x:rect.left,y:rect.top,w:rect.width,h:rect.height};
      let cur={x:start.x,y:start.y,w:start.w,h:start.h};
      const move=(ev:PointerEvent)=>{
        const dx=ev.clientX-start.px, dy=ev.clientY-start.py;
        cur={x:start.x,y:start.y,w:start.w,h:start.h};
        if(dir.includes('e')) cur.w=Math.max(minW,start.w+dx);
        if(dir.includes('w')){ cur.w=Math.max(minW,start.w-dx); cur.x=start.x+(start.w-cur.w); }
        if(dir.includes('s')) cur.h=Math.max(minH,start.h+dy);
        if(dir.includes('n')){ cur.h=Math.max(minH,start.h-dy); cur.y=start.y+(start.h-cur.h); }
        setFloatPos(cur); setSizeText(`${Math.round(cur.w)} × ${Math.round(cur.h)}`);
      };
      const up=()=>{ window.removeEventListener('pointermove',move); window.removeEventListener('pointerup',up); persistFloat(cur); };
      window.addEventListener('pointermove',move); window.addEventListener('pointerup',up);
      return;
    }
    setSizeText(`${Math.round(resolved.w)} × ${Math.round(resolved.h ?? defaultLayout.h)}`);
    startUnifiedResize({
      panelEl: panelRef.current,
      panelId: id,
      dir,
      captureEl: e.currentTarget,
      event: e.nativeEvent,
      minW,
      minH,
      onFinish: (res) => {
        windowManager.updateWindowLayout(
          id,
          {
            x: res.x,
            y: res.y,
            w: res.w,
            ...(res.vert ? { h: res.h } : {}),
            edgeSide: res.edgeSide,
            edgeAnchor: res.edgeAnchor
          },
          { immediatePersist: true, clearPreset: true }
        );
      }
    });
  };

  if (!open) return null;

  const isEdgeDocked = Boolean(win.edgeDocked) && !isSheet && !dockedSide;
  const isEdgeExpanded = Boolean(win.edgeDocked && win.edgeExpanded) && !isSheet && !dockedSide;
  const hiddenByTab = Boolean(win.hiddenByTabGroup) && !isSheet;
  if (dockedSide && minEdge && !isSheet) {
    return (
      <button type="button" className={`nb-edge-btn nb-edge-${minEdge} nb-side-min-btn`}
        data-tip={`${title} — فتح`} aria-label={`فتح ${title}`}
        onClick={()=>setMinimized(null)}>
        <span className="eb-ic">{icon}</span>
      </button>
    );
  }

  return (
    <section
      ref={panelRef}
      dir="rtl"
      role="region"
      aria-label={title}
      data-win-id={id}
      onPointerDownCapture={bringToFront}
      onKeyDown={stopKeyboardPropagation ? (e) => e.stopPropagation() : undefined}
      onKeyUp={stopKeyboardPropagation ? (e) => e.stopPropagation() : undefined}
      className={`nb-panel ${dockedSide ? (floatPos && !isSheet ? 'nb-side-floating' : 'nb-side-docked') : ''} ${win.pinned ? 'pinned' : ''} ${win.collapsed && !isSheet ? 'collapsed' : ''} ${
        isEdgeDocked ? 'edge-docked' : ''
      } ${isEdgeExpanded ? 'edge-expanded' : ''} ${isSheet ? 'nb-as-mobile-sheet' : ''}`}
      style={
        dockedSide
          ? floatPos && !isSheet
            ? { left:`${floatPos.x}px`, top:`${floatPos.y}px`, width:`${floatPos.w}px`, height:`${floatPos.h}px`, zIndex:60 }
            : { zIndex: 60, width:`min(${dockW ?? ROOM_LAYOUT.dockWidth}px,calc(100vw - ${ROOM_LAYOUT.toolbarW + 24}px))` }
          : isSheet
          ? {
              zIndex: win.zIndex + 20,
              display: hiddenByTab ? 'none' : undefined
            }
          : {
              left: `${resolved.x}px`,
              top: `${resolved.y}px`,
              width: `${resolved.w}px`,
              height: win.collapsed ? undefined : `${resolved.h ?? defaultLayout.h}px`,
              zIndex: win.zIndex,
              display: hiddenByTab ? 'none' : undefined
            }
      }
    >
      <header
        className="nb-panel-head"
        onPointerDown={handleStartDrag}
        onDoubleClick={(e) => {
          if (!(e.target as Element | null)?.closest('button') && !isSheet) toggleCollapse();
        }}
      >
        {<span className="nb-grip" dangerouslySetInnerHTML={{ __html: ic('grip', 14) }} />}
        <span className="nb-head-ic">{icon}</span>
        <span className="nb-title">{title}</span>
        {headerExtra}
        <span className="nb-head-actions">
          {!isSheet && !dockedSide && (
            <button
              type="button"
              className={`nb-hbtn ${win.edgeDocked ? 'on' : ''}`}
              data-act="edge"
              data-tip={win.edgeDocked ? 'تثبيت مفتوحة (إلغاء تصغير الحافة)' : 'تصغير للحافة'}
              aria-label={win.edgeDocked ? 'تثبيت مفتوحة' : 'تصغير للحافة'}
              onClick={toggleEdgeDock}
              dangerouslySetInnerHTML={{ __html: ic(win.edgeDocked ? 'panelRestore' : 'panelEdge', 14) }}
            />
          )}
          {dockedSide && !isSheet && (
            <button type="button" className="nb-hbtn" data-act="minedge"
              data-tip="تصغير لأقرب حافة" aria-label="تصغير اللوحة لأقرب حافة"
              onClick={minimizeToNearestEdge}
              dangerouslySetInnerHTML={{ __html: ic('panelEdge', 14) }} />
          )}
          {dockedSide && !isSheet && (
            <button type="button" className="nb-hbtn" data-act="docktoggle"
              data-tip={floatPos ? 'تثبيت اللوحة على اليمين' : 'فصل اللوحة كعائمة (أو اسحبها من العنوان)'}
              aria-label={floatPos ? 'تثبيت اللوحة على اليمين' : 'فصل اللوحة كعائمة'}
              onClick={()=>{ if(floatPos){persistFloat(null); toast('تم تثبيت اللوحة على اليمين');}
                else { const r=panelRef.current?.getBoundingClientRect();
                  persistFloat({x:Math.max(12,(r?.left??window.innerWidth-400)-40),y:64,w:r?.width??380,h:Math.min(r?.height??560,window.innerHeight-90)}); } }}
              dangerouslySetInnerHTML={{ __html: ic(floatPos ? 'panelEdge' : 'panelRestore', 14) }} />
          )}
          <button
            type="button"
            className="nb-hbtn"
            data-act="more"
            data-tip="المزيد من خيارات النافذة"
            aria-label="المزيد من خيارات النافذة"
            onClick={handleOpenOverflow}
            dangerouslySetInnerHTML={{ __html: ic('moreVertical', 14) }}
          />
          <button
            type="button"
            className="nb-hbtn"
            data-act="close"
            data-tip="إغلاق"
            aria-label={`إغلاق ${title}`}
            onClick={() => {
              if (isSheet) windowManager.setActiveMobileSheet(null);
              onClose();
            }}
            dangerouslySetInnerHTML={{ __html: ic('x', 14) }}
          />
        </span>
      </header>

      {win.tabGroupId && win.tabGroupTabs.length > 1 && (
        <div className="nb-tab-strip" role="tablist">
          {win.tabGroupTabs.map((tid) => {
            const tw = allWindows[tid];
            if (!tw) return null;
            const active = tid === id;
            return (
              <button
                key={tid}
                type="button"
                role="tab"
                aria-selected={active}
                className={`nb-tab-chip ${active ? 'on' : ''}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  windowManager.selectTabInGroup(win.tabGroupId!, tid);
                }}
              >
                <span dangerouslySetInnerHTML={{ __html: ic(tw.icon, 13) }} />
                <span>{tw.title}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className={`nb-panel-body ${bodyClassName}`}>{children}</div>
      <div className="nb-size">{sizeText}</div>

      {dockedSide && !floatPos && !isSheet && (
        <div className="nb-dock-resize" role="separator" aria-orientation="vertical" tabIndex={0}
          aria-label="تغيير عرض اللوحة الجانبية" data-tip="اسحب لتغيير عرض اللوحة"
          aria-valuenow={Math.round(dockW ?? ROOM_LAYOUT.dockWidth)}
          aria-valuemin={ROOM_LAYOUT.dockMinW} aria-valuemax={ROOM_LAYOUT.dockMaxW}
          onKeyDown={(e)=>{ if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight') return; e.preventDefault();
            const maxW=Math.max(ROOM_LAYOUT.dockMinW,Math.min(ROOM_LAYOUT.dockMaxW,window.innerWidth-ROOM_LAYOUT.toolbarW-24));
            const next=Math.max(ROOM_LAYOUT.dockMinW,Math.min(maxW,(dockW??ROOM_LAYOUT.dockWidth)+(e.key==='ArrowLeft'?16:-16)));
            setDockW(next); writeRoomLayout(id,'dockw',String(Math.round(next))); }}
          onPointerDown={(e) => handleStartResize('w', e)} />
      )}
      {!isSheet &&
        RESIZE_DIRS.map((d) => (
          <div
            key={d}
            className={`nb-rz nb-rz-${d}`}
            data-dir={d}
            onPointerDown={(e) => handleStartResize(d, e)}
          />
        ))}
    </section>
  );
};
