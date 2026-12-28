import { theme as antdTheme } from 'ant-design-vue'

type Mode = 'light' | 'dark'

// 与 src/styles/index.css 的 :root / [data-theme='dark'] 保持一致，仅在读不到变量时兜底
interface Palette {
  bg: string
  surface: string
  surfaceElevated: string
  fill: string
  text: string
  textSecondary: string
  border: string
  success: string
  warning: string
  danger: string
}

const FALLBACK: Record<Mode, Palette> = {
  light: {
    bg: '#f3f5f8',
    surface: '#ffffff',
    surfaceElevated: '#ffffff',
    fill: '#f0f2f5',
    text: '#172033',
    textSecondary: '#667085',
    border: '#e6eaf0',
    success: '#22c55e',
    warning: '#f59e0b',
    danger: '#ef4444',
  },
  dark: {
    bg: '#0f141c',
    surface: '#161d27',
    surfaceElevated: '#1d2633',
    fill: '#263041',
    text: '#eef2f8',
    textSecondary: '#9ca9ba',
    border: '#2b3645',
    success: '#22c55e',
    warning: '#f59e0b',
    danger: '#ef4444',
  },
}

const readVar = (name: string, fallback: string) => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

/**
 * 用 --nova-* 变量对齐 antd 的基础 token，避免暗色下 antd 与页面各用一套配色。
 * 调用前需先由 theme store 写好 data-theme，否则读到的是上一套模式的变量。
 */
export const buildNovaTheme = (mode: Mode, primaryColor: string) => {
  const base = FALLBACK[mode]

  return {
    algorithm: mode === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: primaryColor,
      borderRadius: 8,
      borderRadiusLG: 12,
      borderRadiusSM: 6,
      fontSize: 14,
      fontFamily: "'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif",
      colorBgLayout: readVar('--nova-bg', base.bg),
      colorBgContainer: readVar('--nova-surface', base.surface),
      colorBgElevated: readVar('--nova-surface-elevated', base.surfaceElevated),
      colorFillSecondary: readVar('--nova-fill', base.fill),
      colorBorder: readVar('--nova-border', base.border),
      colorBorderSecondary: readVar('--nova-border', base.border),
      colorText: readVar('--nova-text', base.text),
      colorTextSecondary: readVar('--nova-text-secondary', base.textSecondary),
      colorSuccess: readVar('--nova-success', base.success),
      colorWarning: readVar('--nova-warning', base.warning),
      colorError: readVar('--nova-danger', base.danger),
      controlHeight: 36,
    },
  }
}
