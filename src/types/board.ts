export interface NbAnimConfig {
  on: boolean;
  glow: boolean;
  hue: boolean;
  dash: boolean;
  duration: number;
  spread: number;
  dir: 'fwd' | 'rev';
  trigger: 'loop' | 'hover' | 'select' | 'paused';
  timing: 'linear' | 'ease';
  mask: boolean;
  origStroke?: string;
  origRoughness?: number;
}

export type BrushTipId =
  | 'classic'
  | 'ruqah_qalam'
  | 'naskh_qalam'
  | 'diwani_ribbon'
  | 'fountain_pen'
  | 'highlighter'
  | 'marker_chisel'
  | 'chalk'
  | 'neon_brush'
  | 'double_calligraphy';

export interface BoundElementRef {
  id: string;
  type: string;
}

export interface NbElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: string;
  strokeWidth?: number;
  strokeStyle?: string;
  roughness?: number;
  opacity?: number;
  groupIds?: string[];
  frameId?: string | null;
  roundness?: { type: number } | null;
  seed?: number;
  version: number;
  versionNonce?: number;
  isDeleted?: boolean;
  boundElements?: BoundElementRef[] | null;
  updated?: number;
  link?: string | null;
  locked?: boolean;
  points?: number[][];
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  startBinding?: { elementId: string; focus: number; gap: number } | null;
  endBinding?: { elementId: string; focus: number; gap: number } | null;
  containerId?: string | null;
  text?: string;
  originalText?: string;
  fontSize?: number;
  fontFamily?: number;
  textAlign?: string;
  verticalAlign?: string;
  lineHeight?: number;
  baseline?: number;
  autoResize?: boolean;
  name?: string;
  fileId?: string;
  status?: string;
  scale?: number[];
  validated?: boolean;
  customData?: {
    nbAnim?: Partial<NbAnimConfig>;
    nbBrush?: { tip: BrushTipId; origStroke?: string };
    nbPen?: { smoothing: number; pressure: number | null; nibAngle: number; processed: boolean };
    nbRtl?: boolean;
    nbHiddenForStudents?: boolean;
    nbOwnerRole?: 'teacher' | 'student';
    nbOwnerId?: string;
    [key: string]: any;
  };
  [key: string]: any;
}

export interface NbAppState {
  activeTool: { type: string };
  selectedElementIds: Record<string, boolean>;
  selectedGroupIds?: Record<string, boolean>;
  editingElement?: any;
  editingLinearElement?: any;
  editingGroupId?: string | null;
  viewBackgroundColor?: string;
  objectsSnapModeEnabled?: boolean;
  scrollX: number;
  scrollY: number;
  zoom: { value: number };
  width: number;
  height: number;
  offsetLeft?: number;
  offsetTop?: number;
  currentItemStrokeColor?: string;
  currentItemBackgroundColor?: string;
  currentItemFillStyle?: string;
  currentItemStrokeWidth?: number;
  currentItemStrokeStyle?: string;
  currentItemRoughness?: number;
  currentItemOpacity?: number;
  currentItemFontFamily?: number;
  currentItemFontSize?: number;
  currentItemTextAlign?: string;
  currentItemStartArrowhead?: string | null;
  currentItemEndArrowhead?: string | null;
  currentItemRoundness?: string;
  [key: string]: any;
}

export interface ExcalidrawApi {
  getSceneElements: () => NbElement[];
  getAppState: () => NbAppState;
  getFiles: () => Record<string, any>;
  updateScene: (scene: {
    elements?: NbElement[];
    appState?: Partial<NbAppState>;
    commitToHistory?: boolean;
  }) => void;
  addFiles: (files: any[]) => void;
  scrollToContent: (
    target?: NbElement[] | NbElement,
    opts?: { fitToViewport?: boolean; animate?: boolean }
  ) => void;
  setActiveTool: (tool: { type: string }) => void;
}

export interface UiPrefs {
  panels: Record<string, boolean>;
  defUI: { toolbar: boolean; props: boolean; footer: boolean };
  colorMode: 'stroke' | 'background';
  bg: string;
  dot: string;
  grid: boolean;
  gridSize: number;
  keyHints: boolean;
  recent: string[];
  fileName: string;
  fontMap: Record<number, string>;
  fontTarget: 'all' | number;
  arabicOnly: boolean;
  autoRtl: boolean;
  previewText: string;
  closedSecs: Record<string, boolean>;
  propsMigrated: boolean;
  defaultLayoutV2: boolean;
  animPaused: boolean;
  laserColor: string;
  brushTip: BrushTipId;
  /** Eraser: 'whole' = native whole-object erase, 'partial' = clip freedraw points. */
  eraserMode: 'whole' | 'partial';
  /** Eraser diameter in scene units. */
  eraserSize: number;
  /** Laser dot diameter / trail width in screen px. */
  laserSize: number;
  /** Laser trail fade duration in ms. */
  laserFadeMs: number;
  laserMode: 'trail' | 'dot' | 'spotlight';
  /** Pen smoothing 0-100 applied (Chaikin) to new freedraw strokes. */
  penSmoothing: number;
  /** Scale new freedraw strokeWidth by captured pointer pressure. */
  penPressure: boolean;
  /** Calligraphy nib angle offset in degrees (0 = brush default). */
  nibAngle: number;
  edgeHoverOpen?: boolean;
  __resetLayout?: boolean;
}

export type DockSide = 'left' | 'right' | 'top' | 'bottom';

export interface PanelLayout {
  x: number;
  y: number;
  w: number | null;
  h: number | null;
  dock?: DockSide | DockSide[] | null;
  autoW?: boolean;
  autoH?: boolean;
  pinned?: boolean;
  collapsed?: boolean;
  edgeDocked?: boolean;
  edgeSide?: DockSide;
  edgeAnchor?: number;
  edgeNoAutoClose?: boolean;
  alwaysOnTop?: boolean;
  tabGroupId?: string | null;
}

export interface PanelDef {
  id: string;
  title: string;
  icon: string;
  desc: string;
  noClose?: boolean;
  minW: number;
  minH: number;
  orient?: boolean;
  build: (body: HTMLElement, listOnly?: boolean) => void;
}

export interface ToolDef {
  id: string;
  icon: string;
  name: string;
  key?: string;
  defaultCombo?: string;
  custom?: () => void;
}

export interface ToolCfg {
  id: string;
  hidden: boolean;
  key: string | null;
}

export type LibTabId = 'images' | 'shapes' | 'text' | 'embed' | 'markdown' | 'physics' | 'emoji';

export interface LibItem {
  id: string;
  title: string;
  createdAt: number;
  dataURL?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  elements?: NbElement[];
  preview?: string;
  text?: string;
  fontSize?: number;
  fontFamily?: number;
  textAlign?: string;
  strokeColor?: string;
  lineHeight?: number;
  kind?: 'html' | 'url';
  html?: string;
  url?: string;
  md?: string;
  /** Built-in library entries (physics symbols / emoji): never persisted to idb, never deletable. */
  builtin?: boolean;
  /** Id of the built-in physics symbol this item inserts (physics tab only). */
  physicsId?: string;
  /** Emoji character this item inserts (emoji tab only). */
  emoji?: string;
}

export type LibData = Record<LibTabId, LibItem[]>;

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
    __nbTrueColor?: boolean;
    React: {
      createElement: (...args: any[]) => any;
    };
    ReactDOM: {
      createRoot: (el: Element | null) => { render: (node: any) => void; unmount?: () => void };
    };
    ExcalidrawLib: {
      Excalidraw: any;
      serializeAsJSON: (elements: any, appState: any, files: any, type: string) => string;
      exportToCanvas: (opts: any) => Promise<HTMLCanvasElement>;
      exportToBlob: (opts: any) => Promise<Blob | null>;
      exportToSvg?: (opts: any) => Promise<SVGElement>;
      getCommonBounds?: (els: any[]) => [number, number, number, number];
    };
    pdfjsLib: {
      GlobalWorkerOptions: { workerSrc: string };
      getDocument: (src: any) => { promise: Promise<any> };
    };
    marked: any;
    katex: any;
    webkitExitFullscreen?: () => void;
  }
  interface Document {
    webkitFullscreenElement?: Element | null;
    webkitExitFullscreen?: () => void;
  }
  interface HTMLElement {
    webkitRequestFullscreen?: () => void;
  }
}
