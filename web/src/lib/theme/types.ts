export type ThemeFamilyId = 'farhaven' | 'vitesse' | 'tokyonight' | 'linear'
export type ThemeMode = 'light' | 'dark'
export type ThemeModePreference = 'system' | 'light' | 'dark'
export type ThemeVariantId =
  | 'farhaven-light'
  | 'farhaven-dark'
  | 'vitesse-light-light'
  | 'vitesse-dark-dark'
  | 'tokyonight-light'
  | 'tokyonight-dark'
  | 'linear-light'
  | 'linear-dark'

export interface FarHavenThemeColors {
  primary: {
    base: string
    foreground?: string
    hover: string
    active: string
    muted: string
  }
  surface: {
    background: string
    foreground: string
    muted: string
    mutedForeground: string
    elevated: string
    elevatedForeground?: string
    subtle?: string
    overlay?: string
    edge?: string
  }
  interactive: {
    border: string
    borderHover: string
    borderFocus?: string
    focus?: string
    focusRing: string
    selection: string
    selectionForeground?: string
    cursor?: string
    hover: string
    active: string
  }
  status: {
    error: string
    errorForeground?: string
    errorBackground?: string
    errorBorder?: string
    warning: string
    warningForeground?: string
    warningBackground?: string
    warningBorder?: string
    success: string
    successForeground?: string
    successBackground?: string
    successBorder?: string
    info: string
    infoForeground?: string
    infoBackground?: string
    infoBorder?: string
  }
  syntax: {
    base: {
      background: string
      comment: string
      keyword: string
      string: string
      number: string
      function: string
      variable: string
      type: string
      operator: string
    }
    highlights: {
      diffAdded: string
      diffAddedBackground?: string
      diffRemoved: string
      diffRemovedBackground?: string
      diffModified: string
      diffModifiedBackground?: string
      lineNumber?: string
      lineNumberActive?: string
    }
  }
  chat: {
    background: string
    userMessageBackground: string
    divider: string
  }
  markdown: {
    link: string
    linkHover?: string
    inlineCode: string
    inlineCodeBackground: string
    blockquote: string
    blockquoteBorder: string
    listMarker?: string
    italic?: string
    hr?: string
  }
  tools: {
    border: string
    icon: string
    title: string
    description: string
    edit: {
      addedBackground: string
      removedBackground: string
      modifiedBackground?: string
      lineNumber?: string
    }
  }
}

export interface FarHavenTheme {
  metadata: {
    id: ThemeVariantId
    family: ThemeFamilyId
    name: string
    variant: ThemeMode
    description: string
  }
  colors: FarHavenThemeColors
  config?: {
    fonts?: {
      sans?: string
      mono?: string
      heading?: string
    }
  }
  corners?: number
}

export interface ThemeFamilyMeta {
  id: ThemeFamilyId
  name: string
  description: string
  lightId: ThemeVariantId
  darkId: ThemeVariantId
  swatchLight: string
  swatchDark: string
}
