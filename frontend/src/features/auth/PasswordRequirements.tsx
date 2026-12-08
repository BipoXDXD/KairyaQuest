import type { MessageKey } from '../../shared/i18n/catalog'
import { useT } from '../../shared/i18n/useT'
import { passwordChecks, type PasswordCheckState } from './authUi'

export interface PasswordRequirementsProps {
  password: string
  'data-testid'?: string
}

const REQUIREMENT_ITEMS: readonly {
  key: keyof PasswordCheckState
  labelKey: MessageKey
}[] = [
  { key: 'length', labelKey: 'auth.password.req.length' },
  { key: 'capitalLetter', labelKey: 'auth.password.req.capitalLetter' },
  { key: 'number', labelKey: 'auth.password.req.number' },
  { key: 'special', labelKey: 'auth.password.req.special' },
  { key: 'asciiOnly', labelKey: 'auth.password.req.asciiOnly' },
]

/**
 * Checklist em tempo real das regras de senha, combinando ícone e cor
 * para orientar sem depender só da cor (WCAG 1.4.1).
 */
export function PasswordRequirements({
  password,
  'data-testid': testId = 'password-requirements',
}: PasswordRequirementsProps) {
  const t = useT()
  const state = passwordChecks(password)
  const hasInput = password.length > 0

  return (
    <div data-testid={testId} className="rounded-ui border border-border-subtle bg-bg-canvas p-3">
      <p className="text-xs font-bold text-text-muted">{t('auth.password.requirementsTitle')}</p>
      <ul className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
        {REQUIREMENT_ITEMS.map(({ key, labelKey }) => {
          const met = state[key]
          const invalidAscii = key === 'asciiOnly' && hasInput && !met
          const toneClass = met
            ? 'text-feedback-success'
            : invalidAscii
              ? 'text-feedback-danger'
              : 'text-text-muted'
          return (
            <li
              key={key}
              data-met={met ? 'true' : 'false'}
              className={`flex items-center gap-2 text-xs ${toneClass}`}
            >
              <span aria-hidden="true" className="inline-flex shrink-0">
                <svg
                  viewBox="0 0 24 24"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {met ? (
                    <path d="M5 12.5 10 17.5 19 7" />
                  ) : invalidAscii ? (
                    <path d="M18 6 6 18M6 6l12 12" />
                  ) : (
                    <circle cx="12" cy="12" r="4" />
                  )}
                </svg>
              </span>
              <span>{t(labelKey)}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
