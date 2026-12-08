import { useState, type InputHTMLAttributes } from 'react'
import { useT } from '../../shared/i18n/useT'
import { Field } from '../../shared/ui'

export interface PasswordFieldProps {
  label: string
  value: string
  onChange: (next: string) => void
  autoComplete: 'current-password' | 'new-password'
  error?: string
  help?: string
  minLength?: number
  maxLength?: number
  disabled?: boolean
  readOnly?: boolean
  'data-testid'?: string
  inputProps?: Omit<
    InputHTMLAttributes<HTMLInputElement>,
    | 'type'
    | 'value'
    | 'onChange'
    | 'autoComplete'
    | 'disabled'
    | 'readOnly'
    | 'minLength'
    | 'maxLength'
  >
}

/**
 * Campo de senha acessível: mantém cola (paste) livre (WCAG 3.3.8) e botão
 * mostrar/ocultar >= 44px para desktop e toque em dispositivos móveis.
 */
export function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  error,
  help,
  minLength,
  maxLength,
  disabled,
  readOnly,
  'data-testid': testId,
  inputProps,
}: PasswordFieldProps) {
  const t = useT()
  const [visible, setVisible] = useState(false)
  const toggleLabel = t('auth.password.show')

  return (
    <Field label={label} help={help} error={error}>
      {(control) => (
        <div className="relative flex items-center">
          <input
            {...inputProps}
            {...control}
            type={visible ? 'text' : 'password'}
            autoComplete={autoComplete}
            minLength={minLength}
            maxLength={maxLength}
            disabled={disabled}
            readOnly={readOnly}
            data-testid={testId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            className={`${control.className} pr-12`}
          />
          <button
            type="button"
            aria-label={toggleLabel}
            aria-pressed={visible}
            disabled={disabled}
            data-testid={testId ? `${testId}-toggle` : undefined}
            onClick={() => setVisible((current) => !current)}
            className="absolute right-1 inline-flex min-h-11 min-w-11 items-center justify-center rounded-ui text-text-muted hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            {visible ? (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M17.94 17.94A10.9 10.9 0 0 1 12 20c-7 0-10-8-10-8a19.7 19.7 0 0 1 5.06-6.94" />
                <path d="M9.9 4.24A10.9 10.9 0 0 1 12 4c7 0 10 8 10 8a19.8 19.8 0 0 1-2.16 3.19" />
                <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                <path d="m2 2 20 20" />
              </svg>
            ) : (
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M2 12s3-8 10-8 10 8 10 8-3 8-10 8-10-8-10-8Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            )}
          </button>
        </div>
      )}
    </Field>
  )
}
