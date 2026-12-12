import { useId, type ReactNode } from 'react'
import type { MessageKey } from '../../shared/i18n/catalog'
import type { Locale } from '../../shared/i18n/locale'
import { plural } from '../../shared/i18n/plural'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import { ART, Badge, Button, Panel, StatusLine } from '../../shared/ui'
import type {
  CheckInIntensity,
  CheckInRead,
  CheckInReasonCode,
  CheckInSuggestedAction,
} from './checkInApi'
import { useKairyaCheckIn } from './useKairyaCheckIn'

export interface KairyaCheckInBannerProps {
  onOpenMission?: (missionId: number) => void
  onOpenFlashcards?: () => void
  onTalkToKairya?: () => void
  refreshSignal?: number
  /** Uma linha a mais no fim do banner. Só é montada com o banner na tela. */
  offer?: ReactNode
}

const INTENSITY_LABEL_KEY: Record<CheckInIntensity, MessageKey> = {
  gentle: 'tutoring.checkIn.intensity.gentle',
  balanced: 'tutoring.checkIn.intensity.balanced',
  firm: 'tutoring.checkIn.intensity.firm',
}

const INTENSITY_MESSAGE_KEY: Record<CheckInIntensity, MessageKey> = {
  gentle: 'tutoring.checkIn.message.gentle',
  balanced: 'tutoring.checkIn.message.balanced',
  firm: 'tutoring.checkIn.message.firm',
}

type TranslateFn = ReturnType<typeof useT>

function reasonText(
  reason: CheckInReasonCode,
  data: CheckInRead,
  locale: Locale,
  t: TranslateFn,
): string {
  switch (reason) {
    case 'overdue_missions':
      return t(
        plural(locale, data.overdue_missions_count, {
          one: 'tutoring.checkIn.reason.overdue_missions.one',
          other: 'tutoring.checkIn.reason.overdue_missions.other',
        }),
        { count: data.overdue_missions_count },
      )
    case 'pending_daily':
      return t('tutoring.checkIn.reason.pending_daily')
    case 'upcoming_missions':
      return t(
        plural(locale, data.upcoming_missions_count, {
          one: 'tutoring.checkIn.reason.upcoming_missions.one',
          other: 'tutoring.checkIn.reason.upcoming_missions.other',
        }),
        { count: data.upcoming_missions_count },
      )
    case 'due_flashcards':
      return t(
        plural(locale, data.due_flashcards_count, {
          one: 'tutoring.checkIn.reason.due_flashcards.one',
          other: 'tutoring.checkIn.reason.due_flashcards.other',
        }),
        { count: data.due_flashcards_count },
      )
  }
}

type PrimaryActionKey = 'mission' | 'flashcards' | 'kairya'

function pickPrimaryAction(
  suggestedAction: CheckInSuggestedAction | null,
  hasMission: boolean,
  hasFlashcards: boolean,
  hasKairya: boolean,
): PrimaryActionKey | null {
  if (suggestedAction === 'resume_mission' && hasMission) return 'mission'
  if (suggestedAction === 'review_flashcards' && hasFlashcards) return 'flashcards'
  if (hasKairya) return 'kairya'
  if (hasMission) return 'mission'
  if (hasFlashcards) return 'flashcards'
  return null
}

/**
 * Banner proativo da Kairya no QG.
 *
 * Só renderiza quando `status === 'active'`; nos demais estados ou em falha de
 * rede permanece silencioso para não interromper o uso do Quartel-General.
 */
export function KairyaCheckInBanner({
  onOpenMission,
  onOpenFlashcards,
  onTalkToKairya,
  refreshSignal = 0,
  offer,
}: KairyaCheckInBannerProps) {
  const t = useT()
  const { locale } = useLocale()
  const headingId = useId()
  const { state, dismiss } = useKairyaCheckIn(refreshSignal)

  if (state.status !== 'ready' || state.data.status !== 'active') {
    return null
  }

  const { data, dismissing, dismissError } = state
  const missionId = data.next_mission_id
  const canOpenMission = missionId !== null && onOpenMission !== undefined
  const canOpenFlashcards = data.due_flashcards_count > 0 && onOpenFlashcards !== undefined
  const canTalkToKairya = onTalkToKairya !== undefined
  const primary = pickPrimaryAction(
    data.suggested_action,
    canOpenMission,
    canOpenFlashcards,
    canTalkToKairya,
  )

  return (
    <div className="mb-6">
      <Panel
        as="section"
        aria-labelledby={headingId}
        elevation="raised"
        data-testid="kairya-checkin-banner"
      >
        <div
          className="flex flex-col gap-3"
          data-intensity={data.intensity}
          data-status={data.status}
        >
          <div className="flex items-start gap-3">
            <div className="size-12 shrink-0 overflow-hidden rounded-ui border border-border-subtle bg-bg-canvas motion-safe:shadow-glow-lantern">
              <img
                src={ART.kairya.avatar}
                alt=""
                width={48}
                height={48}
                className="size-full object-cover"
              />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={headingId} className="font-display text-lg text-text-primary">
                  {t('tutoring.checkIn.title')}
                </h2>
                <Badge
                  tone={data.intensity === 'gentle' ? 'neutral' : 'action'}
                  data-testid="kairya-checkin-intensity"
                >
                  {t(INTENSITY_LABEL_KEY[data.intensity])}
                </Badge>
              </div>
              <p data-testid="kairya-checkin-message" className="mt-1 text-sm text-text-primary">
                {t(INTENSITY_MESSAGE_KEY[data.intensity])}
              </p>
              {data.reason_codes.length > 0 && (
                <ul
                  data-testid="kairya-checkin-reasons"
                  className="mt-2 list-disc space-y-1 pl-4 text-sm text-text-muted"
                >
                  {data.reason_codes.map((reason) => (
                    <li key={reason}>{reasonText(reason, data, locale, t)}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className={dismissError ? undefined : 'sr-only'}>
            <StatusLine
              tone={dismissError ? 'danger' : 'neutral'}
              data-testid="kairya-checkin-status"
            >
              {dismissError ? t('tutoring.checkIn.dismissError') : ''}
            </StatusLine>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {canOpenMission && (
              <Button
                variant={primary === 'mission' ? 'primary' : 'secondary'}
                data-testid="kairya-checkin-open-mission"
                onClick={() => {
                  onOpenMission(missionId)
                }}
              >
                {t('tutoring.checkIn.action.openMission')}
              </Button>
            )}
            {canOpenFlashcards && (
              <Button
                variant={primary === 'flashcards' ? 'primary' : 'secondary'}
                data-testid="kairya-checkin-open-flashcards"
                onClick={onOpenFlashcards}
              >
                {t('tutoring.checkIn.action.openFlashcards')}
              </Button>
            )}
            {canTalkToKairya && (
              <Button
                variant={primary === 'kairya' ? 'primary' : 'secondary'}
                data-testid="kairya-checkin-talk"
                onClick={onTalkToKairya}
              >
                {t('tutoring.checkIn.action.talkToKairya')}
              </Button>
            )}
            <Button
              variant="tertiary"
              loading={dismissing}
              data-testid="kairya-checkin-dismiss"
              onClick={dismiss}
            >
              {dismissing ? t('tutoring.checkIn.dismissing') : t('tutoring.checkIn.dismiss')}
            </Button>
          </div>
          {offer}
        </div>
      </Panel>
    </div>
  )
}
