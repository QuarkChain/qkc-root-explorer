import type { GlobalThemeOverrides } from 'naive-ui'

// Resolve palette variables inside the active network and light/dark theme.
export const explorerTheme: GlobalThemeOverrides = {
  common: { primaryColor: 'var(--accent)' },
  Card: {
    color: 'var(--surface)',
    textColor: 'var(--text)',
    titleTextColor: 'var(--accent)',
    borderColor: 'var(--line)',
    borderRadius: 'var(--card-radius)',
    paddingMedium: '18px var(--card-inset)',
  },
  Table: {
    borderRadius: '0',
    borderColor: 'var(--hairline)',
    lineHeight: '20px',
    thFontWeight: '500',
    thColor: 'var(--tint)',
    thTextColor: 'var(--accent)',
    tdColor: 'var(--surface)',
    tdTextColor: 'var(--text)',
    thPaddingMedium: '12px clamp(6px, 1cqi, 18px)',
    tdPaddingMedium: '12px clamp(6px, 1cqi, 18px)',
  },
}
