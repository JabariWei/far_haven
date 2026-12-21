import { useEffect, useState } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import {
  RiCheckLine,
  RiComputerLine,
  RiEyeLine,
  RiEyeOffLine,
  RiLoader4Line,
  RiMoonLine,
  RiSunLine
} from '@remixicon/react'
import brandIcon from '../../../docs/assets/farhaven.png'
import { ServerArt } from '@/components/layout/ServerArt'
import { useThemeStore } from '@/lib/theme/themeStore'
import { useServerStore } from '@/store/serverStore'

const MIN_PASSWORD_CHARS = 6

export function LoginPage() {
  const authInitialized = useServerStore((s) => s.authInitialized)
  const checkAuthStatus = useServerStore((s) => s.checkAuthStatus)
  const setupPassword = useServerStore((s) => s.setupPassword)
  const login = useServerStore((s) => s.login)
  const mode = useThemeStore((s) => s.mode)
  const modePreference = useThemeStore((s) => s.modePreference)
  const setThemeMode = useThemeStore((s) => s.setMode)
  const dark = mode === 'dark'
  const modeLabel =
    modePreference === 'system'
      ? `跟随系统（当前${dark ? '深色' : '浅色'}）`
      : modePreference === 'dark'
        ? '深色'
        : '浅色'
  const ModeIcon =
    modePreference === 'system' ? RiComputerLine : modePreference === 'dark' ? RiMoonLine : RiSunLine

  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  useEffect(() => {
    void checkAuthStatus()
  }, [checkAuthStatus])

  const isSetup = authInitialized === false
  const isChecking = authInitialized === null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (pending || isChecking) return
    if (isSetup) {
      if (password.length < MIN_PASSWORD_CHARS) {
        setError(`密码长度至少需要 ${MIN_PASSWORD_CHARS} 位`)
        return
      }
      if (!password.trim()) {
        setError('密码不能全为空白')
        return
      }
      if (password !== confirm) {
        setError('两次输入的密码不一致')
        return
      }
      setPending(true)
      setError('')
      try {
        await setupPassword(password)
        setPassword('')
        setConfirm('')
      } catch (err) {
        setError((err as Error).message)
      } finally {
        setPending(false)
      }
      return
    }

    if (!password) return
    setPending(true)
    setError('')
    try {
      await login(password)
      setPassword('')
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="relative isolate min-h-dvh w-full overflow-hidden">
      {/* Transparent floating topbar */}
      <header className="absolute top-0 left-0 right-0 z-10 h-14 flex items-center justify-center px-5">
        <div className="w-full max-w-[1240px] flex items-center justify-between">
          <div
            className="flex items-center gap-2.5 font-medium select-none"
            style={{ color: 'var(--login-topbar-ink)', textShadow: 'var(--login-topbar-shadow)' }}
          >
            <img
              src={brandIcon}
              width={30}
              height={30}
              alt=""
              draggable={false}
              className="w-[30px] h-[30px] rounded-[8px] object-cover shrink-0"
            />
            <span className="text-base sm:text-lg tracking-tight">FarHaven（远栖）</span>
          </div>

          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                aria-label={`外观模式：${modeLabel}`}
                title={`外观模式：${modeLabel}`}
                className="inline-flex items-center justify-center w-9 h-9 rounded-full cursor-pointer transition-colors"
                style={{
                  color: 'var(--login-toggle-ink)',
                  background: 'var(--login-toggle-bg)',
                  border: '1px solid var(--login-toggle-border)',
                  boxShadow: 'var(--login-toggle-shadow)',
                  backdropFilter: 'blur(12px)'
                }}
              >
                <ModeIcon className="w-4 h-4" />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={8}
                className="oc-glass-popover z-50 w-44 p-1.5 border border-[var(--oc-edge)] text-[var(--surface-foreground)]"
              >
                {(
                  [
                    ['system', '跟随系统', RiComputerLine],
                    ['light', '浅色', RiSunLine],
                    ['dark', '深色', RiMoonLine]
                  ] as const
                ).map(([id, label, Icon]) => (
                  <DropdownMenu.Item
                    key={id}
                    onSelect={() => setThemeMode(id)}
                    className="flex items-center gap-2.5 px-2 py-1.5 rounded-md text-xs outline-none cursor-pointer data-[highlighted]:bg-[var(--interactive-selection)]"
                  >
                    <Icon className="w-3.5 h-3.5 text-[var(--surface-muted-foreground)]" />
                    <span className="flex-1">{label}</span>
                    {modePreference === id && (
                      <RiCheckLine className="w-3.5 h-3.5 text-[var(--primary-base)]" />
                    )}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </header>

      <main className="fh-login relative isolate min-h-dvh overflow-hidden">
        <ServerArt dark={dark} />

        <div className="fh-login-stage">
          <section className="fh-login-copy relative isolate justify-self-start min-w-0 max-w-[640px]" aria-labelledby="login-slogan">
            <div className="relative z-10">
              <h1
                id="login-slogan"
                className="m-0 font-semibold tracking-wide"
                style={{
                  fontFamily: 'var(--font-serif)',
                  fontSize: 'var(--login-slogan-size)',
                  lineHeight: 1.38,
                  color: 'var(--login-slogan-ink)',
                  textShadow: 'var(--login-title-shadow)'
                }}
              >
                <span className="block whitespace-normal lg:whitespace-nowrap">
                  带着{' '}
                  <em className="italic font-medium" style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}>
                    Claude
                  </em>{' '}
                  <span className="whitespace-nowrap">逃离原生家庭，</span>
                </span>
                <span className="block whitespace-nowrap" style={{ color: 'var(--login-slogan-gold)' }}>
                  去远方安家。
                </span>
              </h1>
              <p
                className="mt-5 mb-0 flex flex-col gap-1"
                style={{
                  fontSize: 'var(--login-lead-size)',
                  lineHeight: 1.65,
                  color: 'var(--login-lead-ink)',
                  textShadow: 'var(--login-lead-shadow)'
                }}
              >
                <span>每一座岛屿，都是一个独立的 Docker 容器。</span>
                <span>每个 Claude，都拥有自己的世界。</span>
              </p>
            </div>
          </section>

          <form
            onSubmit={(e) => void submit(e)}
            className="fh-login-card relative z-10 justify-self-end flex flex-col justify-center w-full max-w-[390px] p-7 sm:p-8 rounded-[14px]"
            style={{
              color: 'var(--login-card-ink)',
              background: 'var(--login-card-bg)',
              border: '1px solid var(--login-card-border)',
              boxShadow: 'var(--login-card-shadow)',
              backdropFilter: 'var(--login-card-backdrop)',
              WebkitBackdropFilter: 'var(--login-card-backdrop)'
            }}
          >
            {isChecking ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm" style={{ color: 'var(--login-card-muted)' }}>
                <RiLoader4Line className="w-4 h-4 animate-spin" />
                <span>正在检查登录状态…</span>
              </div>
            ) : (
              <>
                <h2 className="m-0 text-xl font-medium tracking-tight" style={{ color: 'var(--login-card-ink)' }}>
                  {isSetup ? '首次设置密码' : '登录工作站'}
                </h2>

                {isSetup ? (
                  <p className="m-0 mt-1.5 mb-5 text-xs leading-relaxed" style={{ color: 'var(--login-card-muted)' }}>
                    无需密钥，请为工作站设置登录密码（至少 {MIN_PASSWORD_CHARS} 位）。
                  </p>
                ) : (
                  <div className="mb-5" />
                )}

                <label htmlFor="fh-login-password" className="block mb-2 text-sm font-medium" style={{ color: 'var(--login-card-ink)' }}>
                  登录密码
                </label>

                <div className="relative flex items-center">
                  <input
                    id="fh-login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={isSetup ? 'new-password' : 'current-password'}
                    autoFocus
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      if (error) setError('')
                    }}
                    placeholder={isSetup ? `设置至少 ${MIN_PASSWORD_CHARS} 位登录密码` : '输入登录密码'}
                    className="w-full h-10 pl-3 pr-10 rounded-[8px] text-sm outline-none transition-shadow"
                    style={{
                      color: 'var(--login-card-ink)',
                      background: 'var(--login-field-bg)',
                      border: '1px solid var(--login-field-border)'
                    }}
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2 inline-flex items-center justify-center w-7 h-7 rounded cursor-pointer opacity-70 hover:opacity-100"
                    style={{ color: 'var(--login-card-ink)' }}
                  >
                    {showPassword ? <RiEyeOffLine className="w-4 h-4" /> : <RiEyeLine className="w-4 h-4" />}
                  </button>
                </div>

                {isSetup && (
                  <div className="mt-4">
                    <label htmlFor="fh-login-confirm" className="block mb-2 text-sm font-medium" style={{ color: 'var(--login-card-ink)' }}>
                      确认密码
                    </label>
                    <div className="relative flex items-center">
                      <input
                        id="fh-login-confirm"
                        type={showConfirm ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={confirm}
                        onChange={(e) => {
                          setConfirm(e.target.value)
                          if (error) setError('')
                        }}
                        placeholder="再次输入登录密码"
                        className="w-full h-10 pl-3 pr-10 rounded-[8px] text-sm outline-none transition-shadow"
                        style={{
                          color: 'var(--login-card-ink)',
                          background: 'var(--login-field-bg)',
                          border: '1px solid var(--login-field-border)'
                        }}
                      />
                      <button
                        type="button"
                        aria-label={showConfirm ? '隐藏确认密码' : '显示确认密码'}
                        onClick={() => setShowConfirm((v) => !v)}
                        className="absolute right-2 inline-flex items-center justify-center w-7 h-7 rounded cursor-pointer opacity-70 hover:opacity-100"
                        style={{ color: 'var(--login-card-ink)' }}
                      >
                        {showConfirm ? <RiEyeOffLine className="w-4 h-4" /> : <RiEyeLine className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                {error && (
                  <p role="alert" className="m-0 mt-2.5 text-xs leading-relaxed break-words" style={{ color: 'var(--login-error-text)' }}>
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={pending || !password || (isSetup && !confirm)}
                  className="mt-6 w-full h-10 rounded-[8px] text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer transition-opacity disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    background: 'var(--login-submit-bg)',
                    color: 'var(--login-submit-text)',
                    boxShadow: pending || !password || (isSetup && !confirm) ? 'none' : 'var(--login-submit-shadow)'
                  }}
                >
                  {pending && <RiLoader4Line className="w-4 h-4 animate-spin" />}
                  <span>
                    {pending
                      ? isSetup
                        ? '保存中…'
                        : '登录中…'
                      : isSetup
                        ? '设置密码并登录'
                        : '登录'}
                  </span>
                </button>

                <p className="m-0 mt-4 text-xs leading-relaxed text-center" style={{ color: 'var(--login-card-muted)' }}>
                  远程访问时，请先建立到服务器的 SSH 隧道。
                </p>
              </>
            )}
          </form>
        </div>
      </main>
    </div>
  )
}
