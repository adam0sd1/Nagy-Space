import type { ExcalidrawApi, NbAppState, NbElement } from '../types/board';

export let api: ExcalidrawApi | null = null;
export let lastAppState: NbAppState | null = null;
export let lastElements: NbElement[] = [];

export function setApi(next: ExcalidrawApi | null): void {
  api = next;
}
export function setLastAppState(next: NbAppState | null): void {
  lastAppState = next;
}
export function setLastElements(next: NbElement[]): void {
  lastElements = next;
}

export let propsSig = '';
export function setPropsSig(v: string): void {
  propsSig = v;
}

export let selSnap = '';
export function setSelSnap(v: string): void {
  selSnap = v;
}

export let propsBusy = false;
export let propsPending = false;
export let pickerOpen = false;
export function setPropsBusy(v: boolean): void {
  propsBusy = v;
}
export function setPropsPending(v: boolean): void {
  propsPending = v;
}
export function setPickerOpen(v: boolean): void {
  pickerOpen = v;
}

export let styleClip: Record<string, any> | null = null;
export function setStyleClip(v: Record<string, any> | null): void {
  styleClip = v;
}

export interface ClassroomRuntimeState {
  role: 'teacher' | 'student' | 'local';
  userId: string;
  sessionId: string | null;
  lockTeacherElements: boolean;
  roomTitle?: string;
  roomCode?: string;
  onEndSession?: (() => void) | null;
}

export let classroomRuntime: ClassroomRuntimeState = {
  role: 'local',
  userId: 'local',
  sessionId: null,
  lockTeacherElements: false
};

export function setClassroomRuntime(patch: Partial<ClassroomRuntimeState>): void {
  const prevRole = classroomRuntime.role;
  const prevLock = classroomRuntime.lockTeacherElements;
  const roomChanged = patch.roomCode !== undefined || patch.roomTitle !== undefined || patch.onEndSession !== undefined;
  classroomRuntime = Object.assign({}, classroomRuntime, patch);
  hooks.refreshClassroomBtn();
  if (roomChanged) hooks.rebuild('main');
  if (classroomRuntime.role !== prevRole || classroomRuntime.lockTeacherElements !== prevLock) {
    hooks.onRuntimePolicyChanged();
  }
}

export function isStudentRole(): boolean {
  return classroomRuntime.role === 'student';
}

export function canStudentEditElement(e: NbElement | null | undefined): boolean {
  if (!isStudentRole()) return true;
  if (lastAppState?.viewModeEnabled) return false;
  if (!e) return true;
  if (classroomRuntime.lockTeacherElements && e.customData?.nbOwnerRole !== 'student') return false;
  return true;
}

export const hooks = {
  rebuild: (_id: string, _listOnly?: boolean) => {},
  applyLayout: (_id: string) => {},
  applyAllLayouts: () => {},
  applyPanelVisibility: () => {},
  applyDefUI: () => {},
  schedulePropsRebuild: () => {},
  scheduleLayers: () => {},
  refreshStatus: (_s?: NbAppState | null) => {},
  openSettings: (_tab?: string) => {},
  openAiModal: (_mode?: string, _mdId?: string | null) => {},
  suggestBoardTitle: () => {},
  polishSelectedTexts: () => {},
  openLibraryWin: (_tab?: string) => {},
  closeLibraryWin: () => {},
  toggleLibraryWin: () => {},
  libOpen: () => false as boolean,
  refreshLibSelBadge: () => {},
  refreshLibBtn: () => {},
  saveSelectionToLibrary: () => {},
  openEmbedDialog: () => {},
  openMdEditor: (_id?: string | null) => {},
  mdToolAction: () => {},
  openHelp: () => {},
  saveNboard: () => {},
  exportPng: () => {},
  clearBoard: () => {},
  loadNboardText: (_text: string) => {},
  animSync: (_els: NbElement[], _s: NbAppState) => {},
  animResync: () => {},
  toggleAllAnim: () => {},
  refreshLayersBtn: () => {},
  toggleMic: () => {},
  toggleCam: () => {},
  toggleScreenShare: () => {},
  toggleChat: () => {},
  refreshMediaBarBtns: () => {},
  toggleBoardRecord: () => {},
  refreshRecordBtn: () => {},
  toggleHideForStudents: (_ids: string[]) => {},
  toggleClassroomWin: () => {},
  refreshClassroomBtn: () => {},
  onRuntimePolicyChanged: () => {},
  toggleEmojiPicker: () => {},
  onRegsSaved: () => {},
  onPrefsChanged: () => {}
};

export function registerHooks(patch: Partial<typeof hooks>): void {
  Object.assign(hooks, patch);
}
