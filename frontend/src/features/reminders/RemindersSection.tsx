import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react'
import { isIosDevice } from '../../pwa/installController'
import { useActivity } from '../../shared/activity/useActivity'
import { useLocale } from '../../shared/i18n/useLocale'
import { useT } from '../../shared/i18n/useT'
import type { SessionScope } from '../../shared/types/account'
import type { ActivityPort } from '../../shared/types/activity'
import { Button, Field, Panel, Skeleton, StatusLine } from '../../shared/ui'
import { DeviceTimeoutError, reminderSyncSettled } from './deviceQueue'
import { readReminderSupport, type ReminderSupport } from './deviceSupport'
import {
  disableThisDevice,
  enableReminders,
  findThisDevice,
  forgetThisDevice,
  turnOffDevice,
} from './reminderDevice'
import {
  fetchReminders,
  FIRST_HOUR,
  LAST_HOUR,
  sendTestReminder,
  updateReminders,
  type ReminderDeviceRead,
  type RemindersRead,
} from './remindersApi'
import {
  activeLine,
  blockNotice,
  deviceLabel,
  enableFailure,
  hourLabel,
  hourSaved,
  httpStatus,
  isOffline,
  PLATFORM_KEY,
  saoPauloNow,
  testFailure,
  wasRefused,
  type Notice,
} from './reminderTexts'

export interface RemindersSectionProps {
  scope: SessionScope
  activity?: ActivityPort
  readOnly?: boolean
  /** Mude o valor para buscar de novo: a pausa salva em outro lugar muda o aviso daqui. */
  refreshSignal?: number
}

type LoadedReminders = {
  status: 'loaded'
  reminders: RemindersRead & { public_key: string }
  own: Awaited<ReturnType<typeof findThisDevice>>
}
type View =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'error'; offline: boolean }
  | LoadedReminders

/** Este aparelho sem inscrição válida não recebe nada: aqui ele conta como desligado. */
function devicesOn({ reminders, own }: LoadedReminders, support: ReminderSupport) {
  const activeId = support === 'ready' && own?.active ? own.id : null
  const devices = reminders.devices.filter(({ id }) => id !== own?.id || activeId !== null)
  return { activeId, devices }
}

const HOURS = Array.from({ length: LAST_HOUR - FIRST_HOUR + 1 }, (_, index) => FIRST_HOUR + index)
const UPDATING: Notice = { tone: 'danger', key: 'reminders.updating' }

async function readView(scope: SessionScope): Promise<View> {
  try {
    // A renovação da abertura pode mudar o que o servidor vai responder.
    await reminderSyncSettled()
    const reminders = await fetchReminders(scope)
    const { public_key } = reminders
    if (public_key === null) return { status: 'unavailable' }
    const available = { ...reminders, public_key }
    return { status: 'loaded', reminders: available, own: await findThisDevice(scope, available) }
  } catch (error) {
    return { status: 'error', offline: isOffline(error) }
  }
}

export function RemindersSection(props: RemindersSectionProps) {
  const { scope } = props
  return (
    <ScopedRemindersSection
      key={`${scope.accountId}:${scope.sessionId}:${String(scope.epoch)}`}
      {...props}
    />
  )
}

function ScopedRemindersSection({
  scope,
  activity,
  readOnly = false,
  refreshSignal = 0,
}: RemindersSectionProps) {
  const t = useT()
  const { port, snapshot } = useActivity(activity)
  const headingId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const latestLoad = useRef(0)
  const appliedLoad = useRef(0)
  const [view, setView] = useState<View>({ status: 'loading' })
  const [support, setSupport] = useState(readReminderSupport)
  const [busy, setBusy] = useState<string | null>(null)
  const busyRef = useRef<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const focusActiveRef = useRef(false)
  const [draftHour, setDraftHour] = useState<number | null>(null)
  const nextHour = useRef<number | null>(null)
  /** O último dia em que se soube aqui que o servidor já encerrou o envio. */
  const closedDay = useRef('')

  /** `undefined` até a primeira leitura que deu certo. */
  const knownBlock = useRef<RemindersRead['blocked_by']>(undefined)

  const showView = useCallback((next: View) => {
    if (next.status === 'loaded') knownBlock.current = next.reminders.blocked_by
    setView(next)
  }, [])

  const load = useCallback(
    async (savedElsewhere = false) => {
      const request = ++latestLoad.current
      const next = await readView(scope)
      // Uma leitura mais nova vence a que chegou atrasada.
      if (request !== latestLoad.current) return next
      appliedLoad.current = request
      const before = knownBlock.current
      showView(next)
      // O aviso visível surge longe do formulário salvo: sem anúncio, o leitor de
      // tela não sabe. Se o bloqueio acabou, o anúncio dele sai.
      if (
        savedElsewhere &&
        next.status === 'loaded' &&
        before !== undefined &&
        before !== next.reminders.blocked_by &&
        devicesOn(next, readReminderSupport()).devices.length > 0
      )
        setNotice(blockNotice(next.reminders))
      return next
    },
    [scope, showView],
  )

  useEffect(() => {
    void load(true)
  }, [load, refreshSignal])

  useEffect(() => {
    // O aluno volta das configurações do navegador com a permissão trocada.
    const reread = () => setSupport(readReminderSupport())
    window.addEventListener('focus', reread)
    return () => window.removeEventListener('focus', reread)
  }, [])

  /**
   * A regra do servidor: a hora cheia que já chegou encerra o dia, e escolher
   * outra mais tarde não o reabre. Vale para a hora nova e para a que ela troca.
   */
  function startsTomorrow(...hours: number[]): boolean {
    const now = saoPauloNow()
    if (hours.some((hour) => now.hour >= hour)) closedDay.current = now.day
    return closedDay.current === now.day
  }

  /** O botão tocado vai sumir da tela: sem isto o foco do teclado cairia no `body`. */
  function focusHeading() {
    headingRef.current?.focus()
  }

  /** Uma ação por vez. Chama `action` ainda dentro do toque, como o iOS exige. */
  async function run(
    name: string,
    action: () => Promise<Notice | null>,
    describeFailure: (error: unknown) => Notice,
  ) {
    if (busyRef.current !== null) return
    const release = port.tryStart()
    if (release === null) {
      setNotice({ ...UPDATING, nearHour: name === 'hour' })
      return
    }
    busyRef.current = name
    setBusy(name)
    setNotice(null)
    try {
      setNotice(await action())
    } catch (error) {
      setNotice(describeFailure(error))
    } finally {
      release()
      busyRef.current = null
      setBusy(null)
    }
  }

  function enable({ public_key, devices }: LoadedReminders['reminders']) {
    // Com outro aparelho já recebendo, o servidor não mexe no dia.
    const isFirst = devices.length === 0
    void run(
      'enable',
      async () => {
        if (!navigator.onLine) return { tone: 'danger', key: 'reminders.enable.offline' }
        const outcome = await enableReminders(scope, public_key)
        if (outcome === 'enabled') {
          focusActiveRef.current = true
          const next = await load()
          if (next.status !== 'loaded') return null
          const { reminder_hour, blocked_by } = next.reminders
          if (!isFirst || blocked_by !== null || !startsTomorrow(reminder_hour)) return null
          return {
            tone: 'success',
            key: 'reminders.enable.startsTomorrow',
            vars: { hour: hourLabel(reminder_hour) },
          }
        }
        const current = outcome === 'unsupported' ? outcome : readReminderSupport()
        setSupport(current)
        if (current === 'ready') return { tone: 'neutral', key: 'reminders.enable.dismissed' }
        focusHeading()
        return null
      },
      enableFailure,
    )
  }

  /**
   * Salva ao trocar. O seletor segue livre durante a gravação, porque as setas
   * do teclado passam por vários horários: o último escolhido vai em seguida.
   */
  function changeHour(loaded: LoadedReminders, hour: number) {
    if (busyRef.current === 'hour') {
      nextHour.current = hour
      setDraftHour(hour)
      return
    }
    const picker = document.activeElement
    let confirmed = loaded.reminders
    let seenLoad = appliedLoad.current
    /** Devolve se dá para afirmar o que vale no servidor. */
    async function reread() {
      const fresh = await load()
      seenLoad = latestLoad.current
      if (fresh.status !== 'loaded') return false
      confirmed = fresh.reminders
      return true
    }
    async function showConfirmed() {
      // Se uma leitura cruzou com a gravação, não dá para saber qual das duas o
      // servidor viu por último: só uma leitura nova vale.
      if (latestLoad.current !== seenLoad) return reread()
      showView({ ...loaded, reminders: confirmed })
      return true
    }
    void run(
      'hour',
      async () => {
        let saved = true
        let tomorrow = false
        // Se a releitura falhar, o seletor sai da tela e o aviso vai para o fim do painel.
        let nearHour = true
        nextHour.current = hour
        setDraftHour(hour)
        try {
          while (nextHour.current !== null) {
            const wanted = nextHour.current
            const before = confirmed.reminder_hour
            nextHour.current = null
            try {
              const { reminder_hour, blocked_by } = await updateReminders(scope, {
                reminder_hour: wanted,
              })
              confirmed = { ...confirmed, reminder_hour, blocked_by }
              saved = true
              if (nextHour.current === null) nearHour = await showConfirmed()
            } catch (error) {
              // Sem uma recusa clara, só o servidor sabe se salvou.
              if (!(await (wasRefused(error) ? showConfirmed() : reread()))) throw error
              saved = confirmed.reminder_hour === wanted
            }
            tomorrow = startsTomorrow(before, confirmed.reminder_hour)
          }
        } finally {
          setDraftHour(null)
        }
        if (saved) return { ...hourSaved(confirmed, tomorrow), nearHour }
        const vars = { hour: hourLabel(confirmed.reminder_hour) }
        return { tone: 'danger', key: 'reminders.hour.failed', vars, nearHour }
      },
      () => {
        // O seletor saiu da tela, porque não há horário a afirmar.
        if ([picker, document.body].includes(document.activeElement)) focusHeading()
        return { tone: 'danger', key: 'reminders.hour.unconfirmed' }
      },
    )
  }

  function turnOff(device: ReminderDeviceRead, isThis: boolean) {
    const vars = { platform: t(PLATFORM_KEY[device.platform]) }
    void run(
      device.id,
      async () => {
        try {
          await (isThis ? disableThisDevice(scope) : turnOffDevice(scope, device.id))
        } catch (error) {
          if (!(error instanceof DeviceTimeoutError)) throw error
          // Não dá para afirmar nem que desligou nem que continua: a lista do servidor diz.
          await load()
          return { tone: 'danger', key: 'reminders.turnOff.browserTimeout' }
        }
        focusHeading()
        await load()
        return isThis
          ? { tone: 'success', key: 'reminders.turnOff.doneThis' }
          : { tone: 'success', key: 'reminders.turnOff.doneOther', vars }
      },
      (error) => {
        const reason = isOffline(error) ? 'offline' : 'failed'
        return isThis
          ? { tone: 'danger', key: `reminders.turnOff.${reason}This` }
          : { tone: 'danger', key: `reminders.turnOff.${reason}Other`, vars }
      },
    )
  }

  function sendTest(id: string) {
    void run(
      'test',
      async () => {
        try {
          await sendTestReminder(scope, id)
          return { tone: 'success', key: 'reminders.test.sent' }
        } catch (error) {
          const status = httpStatus(error)
          if (status !== 410 && status !== 404) throw error
          // O servidor já apagou este aparelho: a inscrição daqui não serve mais.
          // Se o navegador não responder, o servidor já não envia nada mesmo assim.
          await forgetThisDevice(id).catch(() => undefined)
          focusHeading()
          await load()
          return { tone: 'danger', key: 'reminders.test.expired' }
        }
      },
      testFailure,
    )
  }

  if (view.status === 'unavailable') return null

  const locked = snapshot.frozen || readOnly
  return (
    <Panel as="section" aria-labelledby={headingId} data-testid="reminders-section">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="text-xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t('reminders.title')}
          </h2>
          <p className="text-sm text-text-muted">{t('reminders.intro')}</p>
        </div>

        {view.status === 'loading' && (
          <Skeleton lines={1} label={t('reminders.loading')} data-testid="reminders-loading" />
        )}

        {view.status === 'error' && (
          <div className="flex flex-col items-start gap-3">
            <p
              role="alert"
              data-testid="reminders-load-error"
              className="text-sm text-feedback-danger"
            >
              {t(view.offline ? 'reminders.load.offline' : 'reminders.load.failed')}
            </p>
            <Button
              disabled={locked}
              onClick={() => {
                setNotice(null)
                setView({ status: 'loading' })
                focusHeading()
                void load()
              }}
            >
              {t('reminders.load.retry')}
            </Button>
          </div>
        )}

        {view.status === 'loaded' && (
          <LoadedSection
            view={view}
            support={support}
            hour={draftHour ?? view.reminders.reminder_hour}
            busy={busy}
            locked={locked}
            hourNotice={notice?.nearHour ? notice : null}
            focusActiveRef={focusActiveRef}
            onEnable={() => enable(view.reminders)}
            onHourChange={(hour) => changeHour(view, hour)}
            onTurnOff={turnOff}
            onSendTest={sendTest}
          />
        )}

        <NoticeLine notice={notice?.nearHour ? null : notice} data-testid="reminders-status" />
      </div>
    </Panel>
  )
}

/** A região fica montada e vazia: o leitor de tela só anuncia a mudança de uma que já existia. */
function NoticeLine({
  notice,
  'data-testid': testId,
}: {
  notice: Notice | null
  'data-testid': string
}) {
  const t = useT()
  return (
    <div className={notice === null ? 'sr-only' : undefined}>
      <StatusLine tone={notice?.tone} data-testid={testId}>
        {notice === null ? '' : t(notice.key, notice.vars)}
      </StatusLine>
    </div>
  )
}

interface LoadedSectionProps {
  view: LoadedReminders
  support: ReminderSupport
  hour: number
  busy: string | null
  locked: boolean
  hourNotice: Notice | null
  /** Ligado por quem acabou de ativar: o foco vai para a linha de estado assim que ela aparecer. */
  focusActiveRef: RefObject<boolean>
  onEnable: () => void
  onHourChange: (hour: number) => void
  onTurnOff: (device: ReminderDeviceRead, isThis: boolean) => void
  onSendTest: (id: string) => void
}

function LoadedSection({
  view,
  support,
  hour,
  busy,
  locked,
  hourNotice,
  focusActiveRef,
  onEnable,
  onHourChange,
  onTurnOff,
  onSendTest,
}: LoadedSectionProps) {
  const t = useT()
  const { locale } = useLocale()
  const devicesId = useId()
  const { reminders } = view
  const { activeId, devices } = devicesOn(view, support)
  /** O botão em uso segue focável (`aria-busy`); os outros esperam. */
  const button = (name: string) => ({
    loading: busy === name,
    disabled: locked || (busy !== null && busy !== name),
  })

  const focusIfJustEnabled = useCallback(
    (line: HTMLParagraphElement | null) => {
      if (line === null || !focusActiveRef.current) return
      focusActiveRef.current = false
      line.focus()
    },
    [focusActiveRef],
  )

  return (
    <div className="flex flex-col gap-6">
      {activeId !== null ? (
        <p
          ref={focusIfJustEnabled}
          data-testid="reminders-active"
          tabIndex={-1}
          className="text-base font-bold text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {activeLine(t, reminders)}
        </p>
      ) : support === 'ready' ? (
        <div className="flex flex-col items-start gap-3">
          {devices.length === 0 && reminders.blocked_by === null && (
            <p className="text-sm text-text-primary">
              {t('reminders.enable.hour', { hour: hourLabel(reminders.reminder_hour) })}
            </p>
          )}
          <Button {...button('enable')} data-testid="reminders-enable" onClick={onEnable}>
            {t(busy === 'enable' ? 'reminders.enabling' : 'reminders.enable')}
          </Button>
        </div>
      ) : (
        <SupportHelp support={support} />
      )}

      {devices.length > 0 && (
        <>
          {reminders.blocked_by !== null && (
            <p
              data-testid="reminders-blocked"
              className="rounded-ui border border-border-strong bg-bg-raised p-4 text-sm text-text-primary"
            >
              {reminders.blocked_by === 'paused'
                ? t('reminders.blocked.paused')
                : t('reminders.blocked.quietHours', { hour: hourLabel(reminders.reminder_hour) })}
            </p>
          )}

          <div className="flex max-w-md flex-col gap-2">
            <Field label={t('reminders.hour.label')} help={t('reminders.hour.help')}>
              {(control) => (
                <select
                  {...control}
                  disabled={locked || (busy !== null && busy !== 'hour')}
                  value={String(hour)}
                  onChange={(event) => onHourChange(Number(event.target.value))}
                >
                  {HOURS.map((option) => (
                    <option key={option} value={String(option)}>
                      {hourLabel(option)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <NoticeLine notice={hourNotice} data-testid="reminders-hour-status" />
          </div>

          <div className="flex max-w-md flex-col gap-2">
            <h3 id={devicesId} className="font-body text-base font-bold text-text-primary">
              {t('reminders.devices.title')}
            </h3>
            <ul aria-labelledby={devicesId} className="flex flex-col gap-2">
              {devices.map((device) => {
                const isThis = device.id === activeId
                const label = deviceLabel(t, locale, device, isThis)
                return (
                  <li
                    key={device.id}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm"
                  >
                    <span>{label}</span>
                    <Button
                      {...button(device.id)}
                      aria-label={t('reminders.turnOff.name', { device: label })}
                      onClick={() => onTurnOff(device, isThis)}
                    >
                      {t('reminders.turnOff')}
                    </Button>
                  </li>
                )
              })}
            </ul>
          </div>
        </>
      )}

      {activeId !== null && (
        <div className="flex flex-wrap gap-3">
          <Button {...button('test')} onClick={() => onSendTest(activeId)}>
            {t(busy === 'test' ? 'reminders.test.sending' : 'reminders.test')}
          </Button>
        </div>
      )}
    </div>
  )
}

/** Por que este navegador não oferece o botão, e o que fazer. */
function SupportHelp({ support }: { support: Exclude<ReminderSupport, 'ready'> }) {
  const t = useT()
  // No iOS a permissão é do app instalado, e fica nos Ajustes do sistema.
  const deniedKey = isIosDevice(navigator) ? 'reminders.deniedIos' : 'reminders.denied'
  if (support !== 'ios-install')
    return (
      <p data-testid={`reminders-${support}`} className="text-sm text-text-primary">
        {t(support === 'denied' ? deniedKey : 'reminders.unsupported')}
      </p>
    )
  return (
    <div className="flex flex-col gap-2 text-sm text-text-primary">
      <p>{t('reminders.ios.intro')}</p>
      <ol data-testid="reminders-ios-steps" className="flex list-decimal flex-col gap-1 pl-6">
        <li>{t('reminders.ios.share')}</li>
        <li>{t('reminders.ios.add')}</li>
        <li>{t('reminders.ios.open')}</li>
      </ol>
      <p className="text-text-muted">{t('reminders.ios.version')}</p>
    </div>
  )
}
