import type { OpenChamberTheme, ThemeFamilyId, ThemeFamilyMeta, ThemeMode, ThemeVariantId } from './types'

export const THEME_PRESETS: Record<ThemeVariantId, OpenChamberTheme> = {
  'openchamber-light': {
    metadata: {
      id: 'openchamber-light',
      family: 'openchamber',
      name: 'OpenChamber',
      variant: 'light',
      description: 'Vitesse syntax on warm paper with Flexoki accents'
    },
    colors: {
      primary: {
        base: '#b35017',
        foreground: '#ffffff',
        hover: '#9a4310',
        active: '#85390c',
        muted: '#b3501780'
      },
      surface: {
        background: '#fdfcfa',
        foreground: '#262521',
        muted: '#f7f6f4',
        mutedForeground: '#696960',
        elevated: '#f3f2f0',
        subtle: '#f0efec',
        overlay: '#39393420'
      },
      interactive: {
        border: '#e5e1debf',
        selection: '#26252120',
        borderHover: '#cbc7c2',
        focusRing: '#b3501755',
        cursor: '#393a34',
        hover: '#0000000a',
        active: '#00000014'
      },
      status: {
        error: '#b7493f',
        warning: '#886914',
        success: '#517734',
        successForeground: '#ffffff',
        info: '#2c6ebd'
      },
      syntax: {
        base: {
          background: '#faf9f7',
          comment: '#6c826c',
          keyword: '#15764e',
          string: '#c25f4b',
          number: '#177b8f',
          function: '#4e8b18',
          variable: '#bb782a',
          type: '#0e8294',
          operator: '#b94d50'
        },
        highlights: {
          diffAdded: '#1f8a36',
          diffAddedBackground: '#1f8a3625',
          diffRemoved: '#c4413b',
          diffRemovedBackground: '#c4413b25',
          diffModified: '#2d7d8c',
          diffModifiedBackground: '#2d7d8c20',
          lineNumber: '#696960'
        }
      },
      chat: {
        userMessageBackground: '#f3e9e3',
        divider: '#d8d5d0',
        background: '#fdfcfa'
      },
      markdown: {
        link: '#2d7d8c',
        linkHover: '#296aa3',
        inlineCode: '#32613c',
        inlineCodeBackground: '#ecebe7',
        blockquote: '#6b6b63',
        blockquoteBorder: '#d8d5d0',
        listMarker: '#1e754f99',
        italic: '#262521'
      },
      tools: {
        border: '#d8d5d073',
        icon: '#696960',
        title: '#262521',
        description: '#696960',
        edit: {
          addedBackground: '#1f8a3625',
          removedBackground: '#c4413b25',
          modifiedBackground: '#2d7d8c20',
          lineNumber: '#696960'
        }
      }
    }
  },
  'openchamber-dark': {
    metadata: {
      id: 'openchamber-dark',
      family: 'openchamber',
      name: 'OpenChamber',
      variant: 'dark',
      description: 'Vitesse syntax over deep warm neutrals with Flexoki accents'
    },
    colors: {
      primary: {
        base: '#da7c47',
        foreground: '#120f0e',
        hover: '#eb8c57',
        active: '#fd9b66',
        muted: '#da7c4780'
      },
      surface: {
        background: '#151311',
        foreground: '#ebe7dc',
        muted: '#0e0c0b',
        mutedForeground: '#9a978d',
        elevated: '#1b1918',
        subtle: '#171616'
      },
      interactive: {
        border: '#242323bf',
        selection: '#c8c6c52b',
        borderHover: '#504e4c',
        focusRing: '#da7c4755',
        hover: '#ffffff0f',
        active: '#ffffff1a'
      },
      status: {
        error: '#da5b4a',
        warning: '#c67f13',
        success: '#76ad4f',
        info: '#479fe6'
      },
      syntax: {
        base: {
          background: '#100e0d',
          comment: '#7d917d',
          keyword: '#34983a',
          string: '#d58373',
          number: '#279e93',
          function: '#78a952',
          variable: '#c69457',
          type: '#479cb1',
          operator: '#da6b6d'
        },
        highlights: {
          diffAdded: '#4d934e',
          diffAddedBackground: '#4d934e25',
          diffRemoved: '#e0605c',
          diffRemovedBackground: '#e0605c25',
          diffModified: '#5d99a9',
          diffModifiedBackground: '#5d99a920',
          lineNumber: '#949187'
        }
      },
      chat: {
        userMessageBackground: '#2d1c12',
        divider: '#302e2b',
        background: '#151311'
      },
      markdown: {
        link: '#5d99a9',
        linkHover: '#6ba7b8',
        inlineCode: '#99b985',
        inlineCodeBackground: '#171616',
        blockquote: '#949187',
        blockquoteBorder: '#302e2b',
        listMarker: '#4d934e99',
        italic: '#ebe7dc'
      },
      tools: {
        border: '#302e2b73',
        icon: '#949187',
        title: '#ebe7dc',
        description: '#949187',
        edit: {
          addedBackground: '#4d934e25',
          removedBackground: '#e0605c25',
          modifiedBackground: '#5d99a920',
          lineNumber: '#949187'
        }
      }
    }
  },
  'vitesse-light-light': {
    metadata: {
      id: 'vitesse-light-light',
      family: 'vitesse',
      name: 'Vitesse',
      variant: 'light',
      description: 'Crisp minimalist light palette inspired by Vitesse'
    },
    colors: {
      primary: {
        base: '#1c6b48',
        foreground: '#ffffff',
        hover: '#1c6b48',
        active: '#228056',
        muted: '#1c6b4880'
      },
      surface: {
        background: '#ffffff',
        foreground: '#31312c',
        muted: '#f9f9f9',
        mutedForeground: '#6b6b64',
        elevated: '#f5f5f5',
        overlay: '#ffffff80',
        subtle: '#f6f3f3'
      },
      interactive: {
        border: '#e6e2e2f1',
        selection: '#22222218',
        borderHover: '#cbc7c7f5',
        borderFocus: '#635454b8',
        focus: '#00000000',
        focusRing: '#00000050',
        cursor: '#CECDC3',
        hover: '#0000000a',
        active: '#00000014'
      },
      status: {
        error: '#a85757',
        warning: '#a45d2b',
        success: '#1e754f',
        info: '#296aa3'
      },
      syntax: {
        base: {
          background: '#fcfcfc',
          comment: '#a0ada0',
          keyword: '#1e754f',
          string: '#b56959',
          number: '#2f798a',
          function: '#59873a',
          variable: '#b07d48',
          type: '#2e808f',
          operator: '#ab5959'
        },
        highlights: {
          diffAdded: '#1e754f',
          diffAddedBackground: '#1e754f20',
          diffRemoved: '#ab5959',
          diffRemovedBackground: '#ab595920',
          diffModified: '#296aa3',
          diffModifiedBackground: '#296aa320',
          lineNumber: '#6b6b64'
        }
      },
      chat: {
        userMessageBackground: '#e9efec',
        divider: '#00000015',
        background: '#ffffff'
      },
      markdown: {
        link: '#1e754f',
        linkHover: '#1c6b48',
        inlineCode: '#3A631E',
        inlineCodeBackground: '#fcfcfc',
        blockquote: '#757575',
        blockquoteBorder: '#00000015',
        listMarker: '#1c6b4899',
        italic: '#31312c'
      },
      tools: {
        border: '#dbd7d799',
        icon: '#6b6b64',
        title: '#31312c',
        description: '#6b6b64',
        edit: {
          addedBackground: '#1e754f20',
          removedBackground: '#ab595920',
          modifiedBackground: '#296aa320',
          lineNumber: '#6b6b64'
        }
      }
    }
  },
  'vitesse-dark-dark': {
    metadata: {
      id: 'vitesse-dark-dark',
      family: 'vitesse',
      name: 'Vitesse',
      variant: 'dark',
      description: 'Low-contrast emerald dark palette inspired by Vitesse'
    },
    colors: {
      primary: {
        base: '#4d9375',
        foreground: '#121212',
        hover: '#4d9375',
        active: '#5cb08c',
        muted: '#4d937580'
      },
      surface: {
        background: '#121212',
        foreground: '#ede9dd',
        muted: '#0e0e0e',
        mutedForeground: '#878781',
        elevated: '#1b1b1b',
        overlay: '#12121280',
        subtle: '#1e1e1e'
      },
      interactive: {
        border: '#292929cd',
        selection: '#eeeeee18',
        borderHover: '#3c3c3c',
        borderFocus: '#00000000',
        focus: '#00000000',
        focusRing: '#00000050',
        cursor: '#CECDC3',
        hover: '#ffffff0f',
        active: '#ffffff1a'
      },
      status: {
        error: '#cb7676',
        errorForeground: '#121212',
        warning: '#d4976c',
        warningForeground: '#121212',
        success: '#4d9375',
        successForeground: '#121212',
        info: '#6394bf',
        infoForeground: '#121212'
      },
      syntax: {
        base: {
          background: '#101010',
          comment: '#758575dd',
          keyword: '#4d9375',
          string: '#c98a7d',
          number: '#4C9A91',
          function: '#80a665',
          variable: '#bd976a',
          type: '#5d99a9',
          operator: '#cb7676'
        },
        highlights: {
          diffAdded: '#4d9375',
          diffAddedBackground: '#4d937520',
          diffRemoved: '#cb7676',
          diffRemovedBackground: '#cb767620',
          diffModified: '#6394bf',
          diffModifiedBackground: '#6394bf20',
          lineNumber: '#93928c'
        }
      },
      chat: {
        userMessageBackground: '#19241e',
        divider: '#ffffff15',
        background: '#121212'
      },
      markdown: {
        link: '#4d9375',
        linkHover: '#4d9375',
        inlineCode: '#80a665',
        inlineCodeBackground: '#101010',
        blockquote: '#7e7e7c',
        blockquoteBorder: '#ffffff15',
        listMarker: '#4d937599',
        italic: '#ede9dd'
      },
      tools: {
        border: '#2d2c2ca5',
        icon: '#93928c',
        title: '#ede9dd',
        description: '#93928c',
        edit: {
          addedBackground: '#4d937520',
          removedBackground: '#cb767620',
          modifiedBackground: '#6394bf20',
          lineNumber: '#93928c'
        }
      }
    }
  },
  'tokyonight-light': {
    metadata: {
      id: 'tokyonight-light',
      family: 'tokyonight',
      name: 'Tokyo Night',
      variant: 'light',
      description: 'Cool slate daylight palette with cobalt blue accents'
    },
    colors: {
      primary: {
        base: '#195fba',
        foreground: '#ffffff',
        hover: '#1757ab',
        active: '#15509c',
        muted: '#195fba80'
      },
      surface: {
        background: '#e5e6ea',
        foreground: '#1a1e38',
        muted: '#e0e2e6',
        mutedForeground: '#4b5472',
        elevated: '#dcdee3',
        overlay: '#00000066',
        subtle: '#dfe0e4'
      },
      interactive: {
        border: '#00000013',
        selection: '#d0d2da',
        borderHover: '#0000002f',
        borderFocus: '#abcbfa',
        focus: '#abcbfa',
        focusRing: '#abcbfa',
        cursor: '#1f284a',
        hover: '#0000000a',
        active: '#00000014'
      },
      status: {
        error: '#97073a',
        errorBackground: '#97073a1f',
        errorBorder: '#97073a59',
        warning: '#65440a',
        warningBackground: '#65440a1f',
        warningBorder: '#65440a59',
        success: '#314e04',
        successBackground: '#314e041f',
        successBorder: '#314e0459',
        info: '#0a54ae',
        infoBackground: '#0a54ae1f',
        infoBorder: '#0a54ae59'
      },
      syntax: {
        base: {
          background: '#eff0f4',
          comment: '#6b6f7a',
          keyword: '#9854f1',
          string: '#436612',
          number: '#b15c00',
          function: '#1f6fd4',
          variable: '#0f1638',
          type: '#77510a',
          operator: '#1f284a'
        },
        highlights: {
          diffAdded: '#1a705a',
          diffAddedBackground: '#ddfaf0',
          diffRemoved: '#a92351',
          diffRemovedBackground: '#ffeef0',
          diffModified: '#77510a',
          diffModifiedBackground: '#77510a1f',
          lineNumber: '#3b4566',
          lineNumberActive: '#0f1638'
        }
      },
      chat: {
        background: '#e5e6ea',
        userMessageBackground: '#d5dae4',
        divider: '#0000001a'
      },
      markdown: {
        link: '#195cb6',
        linkHover: '#1757ab',
        inlineCode: '#436612',
        inlineCodeBackground: '#dfe0e4',
        blockquote: '#4b5472',
        blockquoteBorder: '#0000001a',
        listMarker: '#195fba99',
        italic: '#1a1e38',
        hr: '#00000013'
      },
      tools: {
        border: '#00000013',
        icon: '#4b5472',
        title: '#1a1e38',
        description: '#4b5472',
        edit: {
          addedBackground: '#ddfaf0',
          removedBackground: '#ffeef0',
          modifiedBackground: '#77510a1f',
          lineNumber: '#3b4566'
        }
      }
    }
  },
  'tokyonight-dark': {
    metadata: {
      id: 'tokyonight-dark',
      family: 'tokyonight',
      name: 'Tokyo Night',
      variant: 'dark',
      description: 'Deep twilight indigo with luminous blue and violet highlights'
    },
    colors: {
      primary: {
        base: '#7aa2f7',
        foreground: '#0f0f18',
        hover: '#85a9f8',
        active: '#8fb1f8',
        muted: '#7aa2f780'
      },
      surface: {
        background: '#13141e',
        foreground: '#eaebf2',
        muted: '#0f0f18',
        mutedForeground: '#8187a8',
        elevated: '#1b1d28',
        subtle: '#191a24'
      },
      interactive: {
        border: '#ffffff0c',
        selection: '#3d4053d5',
        borderHover: '#ffffff33',
        borderFocus: '#afc9fe',
        focus: '#afc9fe',
        focusRing: '#afc9fe',
        cursor: '#c4cefb',
        hover: '#ffffff0f',
        active: '#ffffff13'
      },
      status: {
        error: '#f7768e',
        errorBackground: '#f7768e29',
        errorBorder: '#f7768e73',
        warning: '#e0af68',
        warningBackground: '#e0af6829',
        warningBorder: '#e0af6873',
        success: '#9ece6a',
        successBackground: '#9ece6a29',
        successBorder: '#9ece6a73',
        info: '#7dcfff',
        infoBackground: '#7dcfff29',
        infoBorder: '#7dcfff73'
      },
      syntax: {
        base: {
          background: '#10111b',
          comment: '#565f89',
          keyword: '#bb9af7',
          string: '#a8fc1c',
          number: '#ff9e64',
          function: '#7aa2f7',
          variable: '#f9faff',
          type: '#fdd8a5',
          operator: '#a3abd2'
        },
        highlights: {
          diffAdded: '#5beaff',
          diffAddedBackground: '#001215',
          diffRemoved: '#fec3be',
          diffRemovedBackground: '#240103',
          diffModified: '#fdd8a5',
          diffModifiedBackground: '#fdd8a529',
          lineNumber: '#a3abd2',
          lineNumberActive: '#f9faff'
        }
      },
      chat: {
        background: '#13141e',
        userMessageBackground: '#1a1f32',
        divider: '#ffffff18'
      },
      markdown: {
        link: '#7aa2f7',
        linkHover: '#85a9f8',
        inlineCode: '#a8fc1c',
        inlineCodeBackground: '#191a24',
        blockquote: '#8b92b5',
        blockquoteBorder: '#ffffff18',
        listMarker: '#7aa2f799',
        italic: '#eaebf2',
        hr: '#ffffff0c'
      },
      tools: {
        border: '#ffffff0e',
        icon: '#8b92b5',
        title: '#eaebf2',
        description: '#8b92b5',
        edit: {
          addedBackground: '#001215',
          removedBackground: '#240103',
          modifiedBackground: '#fdd8a529',
          lineNumber: '#a3abd2'
        }
      }
    }
  },
  'linear-light': {
    metadata: {
      id: 'linear-light',
      family: 'linear',
      name: 'Linear',
      variant: 'light',
      description: 'Soft gray sidebar, crisp white workspace, hairline edges, indigo accent'
    },
    colors: {
      primary: {
        base: '#5e6ad2',
        foreground: '#ffffff',
        hover: '#4e5ac0',
        active: '#434eb0',
        muted: '#5e6ad280'
      },
      surface: {
        background: '#ffffff',
        foreground: '#18181b',
        muted: '#f4f4f5',
        mutedForeground: '#6b6f76',
        elevated: '#fafafa',
        elevatedForeground: '#18181b',
        subtle: '#f4f4f5',
        edge: '#ededef'
      },
      interactive: {
        border: '#ededef',
        selection: '#18181b12',
        borderHover: '#dcdce0',
        borderFocus: '#5e6ad2',
        focus: '#5e6ad2',
        focusRing: '#5e6ad2',
        cursor: '#5e6ad2',
        hover: '#00000006',
        active: '#0000000a',
        selectionForeground: '#18181b'
      },
      status: {
        error: '#d93848',
        errorBackground: '#fdf2f3',
        errorBorder: '#d9384844',
        warning: '#b88214',
        warningBackground: '#fef9eb',
        warningBorder: '#b8821444',
        success: '#26875a',
        successBackground: '#effaf4',
        successBorder: '#26875a44',
        info: '#5e6ad2',
        infoBackground: '#f0f1fc',
        infoBorder: '#5e6ad244'
      },
      syntax: {
        base: {
          background: '#f7f7f8',
          comment: '#8b909a',
          keyword: '#5e6ad2',
          string: '#26875a',
          number: '#b87314',
          function: '#2b6cb0',
          variable: '#272930',
          type: '#1d7f84',
          operator: '#6b6f76'
        },
        highlights: {
          diffAdded: '#26875a',
          diffAddedBackground: '#26875a1a',
          diffRemoved: '#d93848',
          diffRemovedBackground: '#d938481a',
          diffModified: '#5e6ad2',
          diffModifiedBackground: '#5e6ad21a',
          lineNumber: '#9ca0a8',
          lineNumberActive: '#4b4f56'
        }
      },
      chat: {
        background: '#ffffff',
        userMessageBackground: '#f4f4f5',
        divider: '#f0f0f2'
      },
      markdown: {
        link: '#5e6ad2',
        linkHover: '#434eb0',
        inlineCode: '#4e5ac0',
        inlineCodeBackground: '#f4f4f5',
        blockquote: '#555860',
        blockquoteBorder: '#5e6ad2',
        listMarker: '#5e6ad299',
        italic: '#272930',
        hr: '#ededef'
      },
      tools: {
        border: '#ededef',
        icon: '#6b6f76',
        title: '#18181b',
        description: '#6b6f76',
        edit: {
          addedBackground: '#26875a1a',
          removedBackground: '#d938481a',
          modifiedBackground: '#5e6ad21a',
          lineNumber: '#9ca0a8'
        }
      }
    },
    corners: 0.75
  },
  'linear-dark': {
    metadata: {
      id: 'linear-dark',
      family: 'linear',
      name: 'Linear',
      variant: 'dark',
      description: 'Near-black issue-tracker palette with hairline edges and indigo accent'
    },
    colors: {
      primary: {
        base: '#5e6ad2',
        foreground: '#ffffff',
        hover: '#525dc0',
        active: '#4954ad',
        muted: '#5e6ad280'
      },
      surface: {
        background: '#111112',
        foreground: '#ededef',
        muted: '#09090a',
        mutedForeground: '#949496',
        elevated: '#1a1a1b',
        elevatedForeground: '#ededef',
        subtle: '#1c1c1d',
        edge: '#171719'
      },
      interactive: {
        border: '#19191b',
        selection: '#c8c8cc28',
        borderHover: '#242426',
        borderFocus: '#5e6ad2',
        focus: '#5e6ad2',
        focusRing: '#5e6ad2',
        cursor: '#828fff',
        hover: '#ffffff0a',
        active: '#ffffff12',
        selectionForeground: '#f7f8f8'
      },
      status: {
        error: '#ff8a95',
        errorBackground: '#2f1d20',
        errorBorder: '#ff8a9566',
        warning: '#dcc245',
        warningBackground: '#2a2614',
        warningBorder: '#dcc24566',
        success: '#4cb782',
        successBackground: '#1a2a22',
        successBorder: '#4cb78266',
        info: '#828fff',
        infoBackground: '#282c42',
        infoBorder: '#5e6ad299'
      },
      syntax: {
        base: {
          background: '#161617',
          comment: '#6b7079',
          keyword: '#8f9bff',
          string: '#8fcf9f',
          number: '#deb15f',
          function: '#6cb6ff',
          variable: '#d0d6e0',
          type: '#6fc5c9',
          operator: '#8c929c'
        },
        highlights: {
          diffAdded: '#4cb782',
          diffAddedBackground: '#4cb78222',
          diffRemoved: '#ff8a95',
          diffRemovedBackground: '#ff8a9526',
          diffModified: '#828fff',
          diffModifiedBackground: '#828fff1f',
          lineNumber: '#5c5d5f',
          lineNumberActive: '#adb3bd'
        }
      },
      chat: {
        background: '#111112',
        userMessageBackground: '#1a1a1b',
        divider: '#171719'
      },
      markdown: {
        link: '#828fff',
        linkHover: '#9ea8ff',
        inlineCode: '#b4bcf7',
        inlineCodeBackground: '#1c1c1d',
        blockquote: '#adb3bd',
        blockquoteBorder: '#5e6ad2',
        listMarker: '#828fff99',
        italic: '#f3faff',
        hr: '#171719'
      },
      tools: {
        border: '#171719',
        icon: '#8c929c',
        title: '#f3faff',
        description: '#adb3bd',
        edit: {
          addedBackground: '#4cb78222',
          removedBackground: '#ff8a9526',
          modifiedBackground: '#828fff1f',
          lineNumber: '#5c5d5f'
        }
      }
    },
    corners: 0.75
  }
}

export const THEME_FAMILIES: readonly ThemeFamilyMeta[] = [
  {
    id: 'openchamber',
    name: 'OpenChamber',
    description: '暖纸与墨色 · Flexoki 橙',
    lightId: 'openchamber-light',
    darkId: 'openchamber-dark',
    swatchLight: '#b35017',
    swatchDark: '#da7c47'
  },
  {
    id: 'vitesse',
    name: 'Vitesse',
    description: '极简清爽 · 翡翠绿',
    lightId: 'vitesse-light-light',
    darkId: 'vitesse-dark-dark',
    swatchLight: '#1c6b48',
    swatchDark: '#4d9375'
  },
  {
    id: 'tokyonight',
    name: 'Tokyo Night',
    description: '冷峻夜色 · 靛蓝紫',
    lightId: 'tokyonight-light',
    darkId: 'tokyonight-dark',
    swatchLight: '#195fba',
    swatchDark: '#7aa2f7'
  },
  {
    id: 'linear',
    name: 'Linear',
    description: '锐利细线 · 曜石靛',
    lightId: 'linear-light',
    darkId: 'linear-dark',
    swatchLight: '#5e6ad2',
    swatchDark: '#828fff'
  }
]

export function resolveTheme(family: ThemeFamilyId, mode: ThemeMode): OpenChamberTheme {
  const meta = THEME_FAMILIES.find((item) => item.id === family) ?? THEME_FAMILIES[0]
  const id = mode === 'dark' ? meta.darkId : meta.lightId
  return THEME_PRESETS[id]
}
