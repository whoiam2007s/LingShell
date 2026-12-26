const TERM_PANEL_HIDDEN_KEY = 'term.panelHidden'

// 终端面板默认显示；localStorage 不可用时按当前会话默认显示，不影响布局和终端本身
export function loadTermPanelOpen(): boolean {
  try { return localStorage.getItem(TERM_PANEL_HIDDEN_KEY) !== '1' } catch { return true }
}

export function saveTermPanelOpen(open: boolean): void {
  try { localStorage.setItem(TERM_PANEL_HIDDEN_KEY, open ? '0' : '1') } catch { /* 只影响下次启动是否记住 */ }
}
