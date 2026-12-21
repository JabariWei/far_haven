import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import * as Tooltip from '@radix-ui/react-tooltip'
import * as Dialog from '@radix-ui/react-dialog'
import { Toaster } from 'sonner'
import { LoginPage } from '@/pages/LoginPage'
import { WorkspacePage } from '@/pages/WorkspacePage'
import { hasUnsavedEditors, useServerStore } from '@/store/serverStore'
import { useThemeStore } from '@/lib/theme/themeStore'

const WorkbenchPage = lazy(() =>
  import('@/pages/WorkbenchPage').then((m) => ({ default: m.WorkbenchPage }))
)

type RouteState =
  | { view: 'workspace' }
  | { view: 'workbench'; name: string }

function parseHashRoute(): RouteState {
  if (typeof window === 'undefined') return { view: 'workspace' }
  const hash = window.location.hash || '#/'
  const match = /^#\/workbench\/([^/?#]+)/.exec(hash)
  if (!match) return { view: 'workspace' }
  try {
    return { view: 'workbench', name: decodeURIComponent(match[1]) }
  } catch {
    return { view: 'workbench', name: match[1] }
  }
}

export function App() {
  const session = useServerStore((s) => s.session)
  const logout = useServerStore((s) => s.logout)
  const mode = useThemeStore((s) => s.mode)

  const [route, setRoute] = useState<RouteState>(() => parseHashRoute())
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)

  useEffect(() => {
    const onHashChange = () => setRoute(parseHashRoute())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  const navigateWorkspace = useCallback(() => {
    window.location.hash = '#/'
    setRoute({ view: 'workspace' })
  }, [])

  const navigateWorkbench = useCallback((name: string) => {
    window.location.hash = `#/workbench/${encodeURIComponent(name)}`
    setRoute({ view: 'workbench', name })
  }, [])

  const executeLogout = async () => {
    if (loggingOut) return
    setLogoutConfirmOpen(false)
    setLoggingOut(true)
    try {
      await logout()
    } finally {
      setLoggingOut(false)
    }
  }

  const requestLogout = useCallback(() => {
    if (loggingOut) return
    if (hasUnsavedEditors()) {
      setLogoutConfirmOpen(true)
      return
    }
    void executeLogout()
  }, [loggingOut])

  return (
    <Tooltip.Provider delayDuration={300}>
      {!session ? (
        <LoginPage />
      ) : route.view === 'workbench' ? (
        <Suspense
          fallback={
            <div className="flex h-dvh w-full items-center justify-center bg-[var(--surface-background)] text-xs text-[var(--surface-muted-foreground)]">
              正在加载工作台…
            </div>
          }
        >
          <WorkbenchPage
            instanceName={route.name}
            onGoBack={navigateWorkspace}
            onRequestLogout={requestLogout}
          />
        </Suspense>
      ) : (
        <WorkspacePage onOpenWorkbench={navigateWorkbench} onRequestLogout={requestLogout} />
      )}

      <Toaster
        position="bottom-right"
        theme={mode}
        richColors
        toastOptions={{
          style: {
            background: 'var(--surface-elevated)',
            color: 'var(--surface-foreground)',
            border: '1px solid var(--oc-edge)',
            boxShadow: 'var(--oc-elevation-floating)'
          }
        }}
      />

      <Dialog.Root open={logoutConfirmOpen} onOpenChange={setLogoutConfirmOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content className="oc-glass-popover fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 p-5 border border-[var(--oc-edge)] outline-none focus:outline-none">
            <Dialog.Title className="m-0 text-sm font-semibold text-[var(--surface-foreground)]">
              退出登录
            </Dialog.Title>
            <Dialog.Description className="mt-2 text-xs leading-relaxed text-[var(--surface-muted-foreground)]">
              当前有未保存的草稿，退出登录将丢失这些修改。确定要退出登录吗？
            </Dialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setLogoutConfirmOpen(false)} className="oc-button">
                取消
              </button>
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => void executeLogout()}
                className="oc-button oc-button-danger"
              >
                {loggingOut ? '退出中…' : '确定退出'}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </Tooltip.Provider>
  )
}
export default App
