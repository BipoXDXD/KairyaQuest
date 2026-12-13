import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { Button } from '../../shared/ui'

export const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface TurnstileRenderOptions {
  sitekey: string
  action: string
  theme: 'dark'
  language: string
  callback: (token: string) => void
  'expired-callback': () => void
  'error-callback': () => void
}

export interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string
  reset: (widgetId: string) => void
  remove: (widgetId: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

export interface TurnstileWidgetProps {
  siteKey: string
  resetSignal: number
  onToken: (token: string | null) => void
}

type WidgetStatus = 'loading' | 'ready' | 'expired' | 'load-error'

export function TurnstileWidget({ siteKey, resetSignal, onToken }: TurnstileWidgetProps) {
  const t = useT()
  const { locale } = useLocale()
  const labelId = useId()
  const sectionRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const widgetIdRef = useRef<string | null>(null)
  const resetSignalRef = useRef(resetSignal)
  const onTokenRef = useRef(onToken)
  const [status, setStatus] = useState<WidgetStatus>('loading')
  const [expiredAtReset, setExpiredAtReset] = useState<number | null>(null)
  const [reloadCount, setReloadCount] = useState(0)

  useLayoutEffect(() => {
    onTokenRef.current = onToken
  }, [onToken])

  useLayoutEffect(() => {
    resetSignalRef.current = resetSignal
  }, [resetSignal])

  useEffect(() => {
    let active = true
    let widgetId: string | null = null
    let targetScript: HTMLScriptElement | null = null

    const renderWidget = () => {
      if (!active) return
      const api = window.turnstile
      if (!api) {
        setStatus('load-error')
        onTokenRef.current(null)
        return
      }
      widgetId = api.render(containerRef.current!, {
        sitekey: siteKey,
        action: 'register',
        theme: 'dark',
        language: locale === 'pt-BR' ? 'pt-br' : 'en',
        callback: (token) => {
          setExpiredAtReset(null)
          setStatus('ready')
          onTokenRef.current(token)
        },
        'expired-callback': () => {
          setExpiredAtReset(resetSignalRef.current)
          setStatus('expired')
          onTokenRef.current(null)
        },
        'error-callback': () => {
          setExpiredAtReset(null)
          setStatus('load-error')
          onTokenRef.current(null)
        },
      })
      widgetIdRef.current = widgetId
      setStatus('ready')
    }

    const handleError = () => {
      setStatus('load-error')
      onTokenRef.current(null)
    }

    if (window.turnstile) {
      queueMicrotask(renderWidget)
    } else {
      const existing = document.querySelector<HTMLScriptElement>(
        `script[src="${TURNSTILE_SCRIPT_URL}"]`,
      )
      targetScript = existing ?? document.createElement('script')
      targetScript.addEventListener('load', renderWidget)
      targetScript.addEventListener('error', handleError)
      if (!existing) {
        const createdScript = targetScript
        // Remove broken <script> even if all consumers unmount before load/error settles.
        createdScript.addEventListener(
          'error',
          () => {
            createdScript.remove()
          },
          { once: true },
        )
        createdScript.addEventListener(
          'load',
          () => {
            if (!window.turnstile) {
              createdScript.remove()
            }
          },
          { once: true },
        )
        createdScript.src = TURNSTILE_SCRIPT_URL
        createdScript.async = true
        createdScript.defer = true
        document.head.appendChild(createdScript)
      }
    }

    return () => {
      active = false
      if (targetScript) {
        targetScript.removeEventListener('load', renderWidget)
        targetScript.removeEventListener('error', handleError)
      }
      if (widgetId !== null && window.turnstile) {
        window.turnstile.remove(widgetId)
        widgetIdRef.current = null
      }
    }
  }, [siteKey, locale, reloadCount])

  useEffect(() => {
    if (resetSignal > 0 && widgetIdRef.current !== null && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current)
    }
  }, [resetSignal])

  const visibleStatus: WidgetStatus =
    status === 'expired' && expiredAtReset !== resetSignal ? 'ready' : status

  function handleRetry() {
    sectionRef.current!.focus()
    setExpiredAtReset(null)
    setStatus('loading')
    onTokenRef.current(null)
    setReloadCount((count) => count + 1)
  }

  return (
    <div
      ref={sectionRef}
      tabIndex={-1}
      role="group"
      aria-labelledby={labelId}
      data-testid="auth-turnstile-section"
      className="flex flex-col gap-2 focus:outline-none"
    >
      <p id={labelId} className="text-sm text-text-muted">
        {t('auth.register.turnstileLabel')}
      </p>
      <div
        hidden={visibleStatus === 'load-error'}
        className="flex min-h-16 flex-col justify-center"
      >
        {visibleStatus === 'loading' && (
          <p role="status" className="text-xs text-text-muted">
            {t('auth.register.turnstileLoading')}
          </p>
        )}
        <div ref={containerRef} data-testid="auth-turnstile-widget" />
      </div>
      {visibleStatus === 'expired' && (
        <p role="status" className="text-sm text-text-muted">
          {t('auth.register.turnstileExpired')}
        </p>
      )}
      {visibleStatus === 'load-error' && (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-feedback-danger">
            {t('auth.register.turnstileLoadError')}
          </p>
          <Button type="button" variant="secondary" onClick={handleRetry}>
            {t('auth.register.turnstileRetry')}
          </Button>
        </div>
      )}
    </div>
  )
}
