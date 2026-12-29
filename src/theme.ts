import type { GlobalThemeOverrides } from 'naive-ui'

// Resolve palette variables inside the active network and light/dark theme.
export const explorerTheme: GlobalThemeOverrides = {
  // Naive UI computes colors from common.primaryColor in JS. Use CSS variables on component styles.
  Popover: {
    color: 'var(--surface)',
    textColor: 'var(--text)',
    borderRadius: 'var(--card-radius)',
    boxShadow: '0 2px 5px color-mix(in srgb, var(--line) 45%, transparent), 0 0 0 1px var(--line)',
  },
  Notification: {
    width: 'min(400px, calc(100vw - 44px))',
    borderRadius: 'var(--card-radius)',
    boxShadow: '0 2px 5px color-mix(in srgb, var(--line) 45%, transparent), 0 0 0 1px var(--line)',
    color: 'var(--surface)',
    headerTextColor: 'var(--text)',
    textColor: 'var(--text)',
    descriptionTextColor: 'var(--muted)',
    closeIconColor: 'var(--muted)',
    closeIconColorHover: 'var(--accent)',
    closeColorHover: 'var(--tint)',
  },
  Select: {
    menuBoxShadow: '0 2px 5px color-mix(in srgb, var(--line) 45%, transparent), 0 0 0 1px var(--line)',
    peers: {
      InternalSelection: {
        heightMedium: '48px', fontSizeMedium: '14px', paddingSingle: '0 16px',
        borderRadius: 'var(--card-radius)', color: 'var(--surface)', colorActive: 'var(--surface)',
        colorDisabled: 'var(--surface)', textColor: 'var(--text)', textColorDisabled: 'var(--text)',
        placeholderColor: 'var(--muted)', arrowColor: 'var(--muted)',
        border: '1px solid var(--line)', borderFocus: '1px solid var(--line)',
        borderActive: '1px solid var(--accent)', borderHover: '1px solid var(--line)',
        boxShadowFocus: 'none', boxShadowActive: 'none',
      },
      InternalSelectMenu: {
        borderRadius: 'var(--card-radius)', color: 'var(--surface)', paddingMedium: '4px',
        optionHeightMedium: '40px', optionPaddingMedium: '0 28px 0 12px',
        optionTextColor: 'var(--text)', optionTextColorActive: 'var(--accent)',
        optionTextColorDisabled: 'color-mix(in srgb, var(--muted) 65%, var(--surface))',
        optionTextColorPressed: 'var(--accent)', optionCheckColor: 'var(--accent)',
        optionColorPending: 'var(--tint)', optionColorActive: 'var(--selected)',
        optionColorActivePending: 'var(--selected)',
      },
    },
  },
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
