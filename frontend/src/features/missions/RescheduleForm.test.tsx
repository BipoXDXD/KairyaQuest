import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityProvider } from '../../shared/activity/useActivity'
import { isoToSaoPauloCivil } from '../../shared/lib/deadline'
import type { Locale } from '../../shared/i18n/locale'
import { en } from '../../shared/i18n/messages/en'
import type { Mission } from '../../shared/types/mission'
import { renderWithI18n } from '../../test/i18n'
import type { RescheduleFailure } from './rescheduleFailure'
import { RescheduleForm } from './RescheduleForm'
import type { OpenReschedule, RescheduleDraft } from './types'

const missao: Mission = {
  id: 7,
  instructions: 'Ler o capitulo 3 de algoritmos',
  completion_criterion: 'Resumo de uma pagina entregue',
  difficulty: 3,
  estimated_minutes: 45,
  mission_type: 'avulsa',
  day: null,
  deadline: '2026-10-02T21:00:00Z',
  state: 'pendente',
  availability: 'disponivel',
  started_at: null,
  completed_at: null,
  xp: 100,
  actual_duration_minutes: null,
  verification: null,
  evidence: null,
  evaluation: null,
  reschedules: [],
}

const falhaEdit: RescheduleFailure = {
  message: 'missions.rescheduleFailure.deadlinePassed.message',
  recovery: 'missions.rescheduleFailure.deadlinePassed.recovery',
  action: 'edit',
}
const falhaRetry: RescheduleFailure = {
  message: 'missions.rescheduleFailure.unconfirmed.message',
  recovery: 'missions.rescheduleFailure.unconfirmed.recovery',
  action: 'retry',
}
const falhaNovaChave: RescheduleFailure = {
  message: 'missions.failure.reusedOperation',
  recovery: 'missions.failure.tryAgain',
  action: 'retry-with-new-operation',
}

type Props = Parameters<typeof RescheduleForm>[0]

function renderForm(props: Partial<Props> = {}, locale: Locale = 'pt-BR') {
  const onSubmit = vi.fn<(draft: RescheduleDraft) => void>()
  const onSave = vi.fn<(open: OpenReschedule | null) => void>()
  const all: Props = {
    mission: missao,
    disabled: false,
    failure: null,
    onSubmit,
    saved: null,
    onSave,
    pendingRetry: null,
    ...props,
  }
  const view = renderWithI18n(<RescheduleForm {...all} />, { locale })
  const rerender = (next: Partial<Props>) => {
    view.rerender(<RescheduleForm {...all} {...next} />)
  }
  /** O rascunho do ultimo envio: o que o registro guarda com a chave retida. */
  const enviado = () => {
    const last = onSubmit.mock.lastCall
    if (last === undefined) throw new Error('nada foi enviado')
    return last[0]
  }
  return { onSubmit, onSave, rerender, enviado }
}

const toggle = () => screen.getByRole('button', { name: 'Reagendar prazo' })
const campo = () => screen.getByLabelText('Novo prazo (horário de Brasília)')
const salvar = () => screen.getByTestId('reschedule-submit')

function abrir() {
  fireEvent.click(toggle())
}

describe('RescheduleForm: rascunho persistente', () => {
  const saved: OpenReschedule = {
    openedFor: missao.deadline,
    openedAtMs: Date.parse('2026-10-01T12:00:00Z'),
    draft: { civil: '2026-10-05T18:00', reason: 'dificuldade', originalDeadline: missao.deadline },
  }
  it('fechar conserva campos e reabrir restaura a edição, sem descartar nem enviar', () => {
    const { onSave, onSubmit } = renderForm({ saved, preserveDraft: true })
    fireEvent.change(campo(), { target: { value: '2026-10-06T10:00' } })
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle())
    expect(campo()).toHaveValue('2026-10-06T10:00')
    expect(screen.getByLabelText('Dificuldade')).toBeChecked()
    expect(onSave.mock.calls.some(([value]) => value === null)).toBe(false)
    expect(onSubmit).not.toHaveBeenCalled()
  })
  it('server_deadline_change_does_not_send nem descarta campos ou retry desconhecido', () => {
    const { onSave, onSubmit, rerender } = renderForm({
      saved,
      preserveDraft: true,
      pendingRetry: saved.draft,
    })
    rerender({ mission: { ...missao, deadline: '2026-10-08T21:00:00Z' } })
    expect(campo()).toHaveValue('2026-10-05T18:00')
    expect(screen.getByLabelText('Dificuldade')).toBeChecked()
    expect(onSave).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByTestId('reschedule-retry-original')).toBeEnabled()
  })
  it('descarte explícito apaga só o rascunho; retry original permanece disponível', () => {
    const { onSave, onSubmit } = renderForm({
      saved,
      preserveDraft: true,
      pendingRetry: saved.draft,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Descartar rascunho do prazo' }))
    expect(onSave).toHaveBeenCalledExactlyOnceWith(null)
    expect(screen.queryByTestId('reschedule-deadline')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('reschedule-retry-original'))
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(saved.draft)
  })
  it('confirmação correspondente fecha só o editor já removido do registro e mantém foco', () => {
    const { rerender } = renderForm({ saved, preserveDraft: true })
    salvar().focus()
    fireEvent.click(salvar())
    rerender({
      mission: { ...missao, deadline: '2026-10-05T21:00:00Z' },
      saved: null,
      confirmed: true,
    })
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(document.activeElement).toBe(toggle())
    fireEvent.click(toggle())
    expect(campo()).toHaveValue('2026-10-05T18:00')
  })
  it('confirmação não fecha uma edição mais nova mantida no registro', () => {
    renderForm({ saved, preserveDraft: true, confirmed: true })
    expect(campo()).toHaveValue('2026-10-05T18:00')
  })
  it('depois da confirmação sem editor aberto, um novo gesto inicia outro rascunho', () => {
    renderForm({ preserveDraft: true, confirmed: true })
    fireEvent.click(toggle())
    expect(campo()).toHaveValue('2026-10-02T18:00')
  })
  it('restaura prazo antigo na montagem sem descartar conteúdo e separa retry dos campos novos', () => {
    const { onSubmit, onSave } = renderForm({
      preserveDraft: true,
      saved: { ...saved, openedFor: '2026-09-20T21:00:00Z' },
      pendingRetry: saved.draft,
    })
    expect(campo()).toHaveValue('2026-10-05T18:00')
    fireEvent.change(campo(), { target: { value: '' } })
    expect(salvar()).toBeDisabled()
    fireEvent.click(screen.getByTestId('reschedule-retry-original'))
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(saved.draft)
    expect(onSave.mock.calls.some(([value]) => value === null)).toBe(false)
  })
  it('as novas ações usam i18n e respeitam bloqueio durante envio', () => {
    renderForm({ saved, preserveDraft: true, pendingRetry: saved.draft, disabled: true }, 'en')
    expect(
      screen.getByRole('button', { name: en['missions.reschedule.retryOriginal'] }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', { name: en['missions.reschedule.discardDraft'] }),
    ).toBeDisabled()
    expect(screen.getByText(en['missions.reschedule.originalPending'])).toBeVisible()
  })
})

describe('RescheduleForm', () => {
  it('comeca recolhido: o disclosure diz aria-expanded=false e os campos nao estao no documento', () => {
    renderForm()
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('Novo prazo (horário de Brasília)')).not.toBeInTheDocument()
    expect(screen.queryByTestId('reschedule-submit')).not.toBeInTheDocument()
  })

  it('aberto, o campo vem com o prazo atual na hora civil de Sao Paulo, e o disclosure controla a regiao', () => {
    renderForm({ describedBy: 'titulo-7' })
    abrir()
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(toggle()).toHaveAttribute('aria-describedby', 'titulo-7')
    const regiao = document.getElementById(toggle().getAttribute('aria-controls') ?? '')
    expect(regiao).not.toBeNull()
    expect(regiao).toContainElement(campo())
    expect(campo()).toHaveAttribute('type', 'datetime-local')
    // 21:00Z e 18:00 em SP; o processo de teste esta em Asia/Tokyo.
    expect(campo()).toHaveValue(isoToSaoPauloCivil(missao.deadline))
    expect(campo()).toHaveValue('2026-10-02T18:00')
  })

  it('o grupo "Por que reagendar?" tem os tres motivos, nenhum marcado', () => {
    renderForm()
    abrir()
    const grupo = screen.getByRole('group', { name: 'Por que reagendar?' })
    expect(grupo.tagName).toBe('FIELDSET')
    const radios = within(grupo).getAllByRole('radio')
    expect(radios).toHaveLength(3)
    expect(radios.map((radio) => radio.getAttribute('value'))).toEqual([
      'dificuldade',
      'falta_de_tempo',
      'mudanca_de_prioridade',
    ])
    for (const radio of radios) {
      expect(radio).not.toBeChecked()
    }
    expect(within(grupo).getByLabelText('Dificuldade')).toBeInTheDocument()
    expect(within(grupo).getByLabelText('Falta de tempo')).toBeInTheDocument()
    expect(within(grupo).getByLabelText('Mudança de prioridade')).toBeInTheDocument()
  })

  it('sem motivo, "Salvar novo prazo" fica desabilitado, com o porque em texto ligado ao botao', () => {
    renderForm()
    abrir()
    expect(salvar()).toHaveTextContent('Salvar novo prazo')
    expect(salvar()).toBeDisabled()
    const motivo = screen.getByTestId('reschedule-blocked')
    expect(motivo).toHaveTextContent('Escolha o motivo para salvar o novo prazo.')
    expect(salvar()).toHaveAttribute('aria-describedby', motivo.id)
  })

  it('sem data, fica desabilitado e diz que falta o prazo', () => {
    renderForm()
    abrir()
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    fireEvent.change(campo(), { target: { value: '' } })
    expect(salvar()).toBeDisabled()
    expect(screen.getByTestId('reschedule-blocked')).toHaveTextContent(
      'Informe a data e a hora do novo prazo.',
    )
  })

  it('uma hora que nao existe em Sao Paulo (inicio do horario de verao) fica desabilitada', () => {
    renderForm()
    abrir()
    fireEvent.click(screen.getByLabelText('Dificuldade'))
    fireEvent.change(campo(), { target: { value: '2018-11-04T00:30' } })
    expect(campo()).toHaveValue('2018-11-04T00:30')
    expect(salvar()).toBeDisabled()
    expect(screen.getByTestId('reschedule-blocked')).toHaveTextContent(
      'Esse horário não existe no horário de Brasília. Escolha outro.',
    )
  })

  it('com prazo e motivo, salva o rascunho: a hora civil e o motivo escolhido', () => {
    const { onSubmit } = renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2026-10-05T18:00' } })
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    expect(screen.queryByTestId('reschedule-blocked')).not.toBeInTheDocument()
    expect(salvar()).toBeEnabled()
    expect(salvar()).not.toHaveAttribute('aria-describedby')

    fireEvent.click(salvar())

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({
      civil: '2026-10-05T18:00',
      reason: 'falta_de_tempo',
      originalDeadline: '2026-10-02T21:00:00Z',
    })
  })

  it('disabled trava campos, motivos e o botao (um envio em voo)', () => {
    const { rerender } = renderForm()
    abrir()
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    rerender({ disabled: true })
    expect(campo()).toBeDisabled()
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).toBeDisabled()
    }
    expect(salvar()).toBeDisabled()
  })

  it('falha "edit": a mensagem com role=alert, e o formulario fica aberto com o que foi digitado', () => {
    const { rerender, onSubmit } = renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2026-09-01T08:00' } })
    fireEvent.click(screen.getByLabelText('Dificuldade'))
    fireEvent.click(salvar())
    rerender({ disabled: true })

    rerender({ disabled: false, failure: falhaEdit })

    const erro = screen.getByTestId('reschedule-error')
    expect(erro).toHaveAttribute('role', 'alert')
    expect(erro).toHaveTextContent('O novo prazo precisa estar no futuro.')
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(campo()).toHaveValue('2026-09-01T08:00')
    expect(screen.getByLabelText('Dificuldade')).toBeChecked()
    // Corrigir: os campos continuam editaveis, e o botao volta a ser o de salvar.
    expect(campo()).toBeEnabled()
    expect(salvar()).toHaveTextContent('Salvar novo prazo')
    fireEvent.change(campo(), { target: { value: '2026-10-09T08:00' } })
    fireEvent.click(salvar())
    expect(onSubmit).toHaveBeenLastCalledWith({
      civil: '2026-10-09T08:00',
      reason: 'dificuldade',
      originalDeadline: '2026-10-02T21:00:00Z',
    })
  })

  it('falha "retry": o aviso ligado ao botao, e "Tentar de novo" sem mudar nada reenvia o MESMO rascunho (F13)', () => {
    const { rerender, onSubmit, enviado } = renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2026-10-05T18:00' } })
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    fireEvent.click(salvar())

    rerender({ failure: falhaRetry, pendingRetry: enviado() })

    expect(screen.getByTestId('reschedule-error')).toHaveTextContent(
      'Não foi possível confirmar o reagendamento. Tentar de novo é seguro: nada será duplicado.',
    )
    const aviso = screen.getByTestId('reschedule-retry-notice')
    expect(aviso).toHaveTextContent(
      'O pedido anterior pode ter chegado. Sem mudar nada, “Tentar de novo” o reenvia com segurança.',
    )
    // Os campos continuam editaveis: mudar e uma decisao da pessoa, e quem
    // troca a chave nesse caso e o cartao.
    expect(campo()).toBeEnabled()
    expect(salvar()).toBeEnabled()
    expect(salvar()).toHaveTextContent('Tentar de novo')
    expect(salvar().getAttribute('aria-describedby')?.split(' ')).toContain(aviso.id)

    fireEvent.click(salvar())

    expect(onSubmit).toHaveBeenCalledTimes(2)
    expect(onSubmit.mock.calls[1]).toEqual(onSubmit.mock.calls[0])
  })

  it('falha "retry" e a pessoa muda o rascunho: o botao volta a "Salvar novo prazo" e o aviso sai', () => {
    const { rerender, onSubmit, enviado } = renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2026-10-05T18:00' } })
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    fireEvent.click(salvar())
    rerender({ failure: falhaRetry, pendingRetry: enviado() })

    fireEvent.click(screen.getByLabelText('Dificuldade'))

    expect(salvar()).toHaveTextContent('Salvar novo prazo')
    expect(screen.queryByTestId('reschedule-retry-notice')).not.toBeInTheDocument()
    fireEvent.click(salvar())
    expect(onSubmit).toHaveBeenLastCalledWith({
      civil: '2026-10-05T18:00',
      reason: 'dificuldade',
      originalDeadline: '2026-10-02T21:00:00Z',
    })

    // O que conta e o ULTIMO envio: voltar ao motivo do primeiro ja e outro pedido.
    rerender({ failure: falhaRetry, pendingRetry: enviado() })
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    expect(salvar()).toHaveTextContent('Salvar novo prazo')
  })

  it('falha "retry" e a pessoa muda SO a data: o botao volta a "Salvar novo prazo"', () => {
    const { rerender, onSubmit, enviado } = renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2026-10-05T18:00' } })
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    fireEvent.click(salvar())
    rerender({ failure: falhaRetry, pendingRetry: enviado() })
    expect(salvar()).toHaveTextContent('Tentar de novo')

    fireEvent.change(campo(), { target: { value: '2026-10-06T18:00' } })

    expect(salvar()).toHaveTextContent('Salvar novo prazo')
    expect(screen.queryByTestId('reschedule-retry-notice')).not.toBeInTheDocument()
    fireEvent.click(salvar())
    expect(onSubmit).toHaveBeenLastCalledWith({
      originalDeadline: '2026-10-02T21:00:00Z',
      civil: '2026-10-06T18:00',
      reason: 'falta_de_tempo',
    })
  })

  it('falha "retry-with-new-operation": "Tentar de novo", mas os campos continuam editaveis', () => {
    const { rerender } = renderForm()
    abrir()
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    fireEvent.click(salvar())

    rerender({ failure: falhaNovaChave })

    expect(salvar()).toHaveTextContent('Tentar de novo')
    expect(campo()).toBeEnabled()
    expect(screen.queryByTestId('reschedule-retry-notice')).not.toBeInTheDocument()
  })

  it('o sucesso (o prazo da missao mudou) fecha o disclosure e devolve o foco ao botao dele', () => {
    const { rerender } = renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2026-10-05T18:00' } })
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    salvar().focus()
    fireEvent.click(salvar())
    rerender({ disabled: true })

    rerender({ disabled: false, mission: { ...missao, deadline: '2026-10-05T21:00:00Z' } })

    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('reschedule-submit')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(toggle())
  })

  it('o sucesso nao rouba o foco de quem ja foi para outro lugar', () => {
    const outro = document.createElement('button')
    document.body.appendChild(outro)
    const { rerender } = renderForm()
    abrir()
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    fireEvent.click(salvar())
    outro.focus()

    rerender({ mission: { ...missao, deadline: '2026-10-05T21:00:00Z' } })

    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(document.activeElement).toBe(outro)
    outro.remove()
  })

  it('reaberto depois do sucesso, o campo traz o prazo NOVO e nenhum motivo marcado', () => {
    const { rerender } = renderForm()
    abrir()
    fireEvent.click(screen.getByLabelText('Falta de tempo'))
    fireEvent.click(salvar())
    rerender({ mission: { ...missao, deadline: '2026-10-05T21:00:00Z' } })

    abrir()

    expect(campo()).toHaveValue('2026-10-05T18:00')
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio).not.toBeChecked()
    }
  })

  it('fechar pelo botao recolhe; reabrir recomeca do prazo atual', () => {
    renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2026-12-01T09:00' } })
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('Novo prazo (horário de Brasília)')).not.toBeInTheDocument()

    abrir()

    expect(campo()).toHaveValue('2026-10-02T18:00')
  })

  it('em en, rotulos, bloqueios, aviso e botoes saem do catalogo ingles', () => {
    const { rerender, enviado } = renderForm({}, 'en')
    fireEvent.click(screen.getByRole('button', { name: en['missions.reschedule.toggle'] }))
    const prazo = screen.getByLabelText(en['missions.reschedule.deadlineLabel'])
    expect(
      screen.getByRole('group', { name: en['missions.reschedule.reasonLegend'] }),
    ).toBeVisible()
    expect(screen.getByTestId('reschedule-blocked')).toHaveTextContent(
      en['missions.reschedule.blocked.missingReason'],
    )

    fireEvent.change(prazo, { target: { value: '' } })
    expect(screen.getByTestId('reschedule-blocked')).toHaveTextContent(
      en['missions.reschedule.blocked.missingDeadline'],
    )

    fireEvent.change(prazo, { target: { value: '2026-10-05T18:00' } })
    fireEvent.click(screen.getByTestId('reschedule-reason-falta_de_tempo'))
    expect(salvar()).toHaveTextContent(en['missions.reschedule.submit'])
    fireEvent.click(salvar())
    rerender({ failure: falhaRetry, pendingRetry: enviado() })

    expect(screen.getByTestId('reschedule-retry-notice')).toHaveTextContent(
      en['missions.reschedule.retryNotice'],
    )
    expect(salvar()).toHaveTextContent(en['missions.action.retry'])
  })
})

describe('RescheduleForm: o rascunho mora no registro (pendencia 112)', () => {
  const guardado: OpenReschedule = {
    openedFor: missao.deadline,
    openedAtMs: Date.parse('2026-09-23T15:00:00Z'),
    draft: { civil: '2026-10-05T18:00', reason: 'dificuldade', originalDeadline: missao.deadline },
  }

  it('monta aberto com o reagendamento guardado: prazo, motivo e a janela de quando abriu', () => {
    renderForm({ saved: guardado })

    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(campo()).toHaveValue('2026-10-05T18:00')
    expect(screen.getByLabelText('Dificuldade')).toBeChecked()
    expect(campo()).toHaveAttribute('min', '2026-09-23T12:00')
    expect(salvar()).toHaveTextContent('Salvar novo prazo')
  })

  it('guardado com outro prazo (a missao ja mudou), monta fechado e nao rouba o foco', () => {
    renderForm({ saved: { ...guardado, openedFor: '2026-09-30T21:00:00Z' } })

    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('reschedule-submit')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(document.body)
  })

  it('guardado com outro prazo, a montagem o descarta do registro, uma vez so', () => {
    const { onSave, rerender } = renderForm({
      saved: { ...guardado, openedFor: '2026-09-30T21:00:00Z' },
    })

    expect(onSave).toHaveBeenCalledExactlyOnceWith(null)
    rerender({ disabled: true })
    expect(onSave).toHaveBeenCalledTimes(1)
  })

  it('o descarte da montagem nao apaga o reagendamento aberto depois dela', () => {
    const { onSave, rerender } = renderForm({
      saved: { ...guardado, openedFor: '2026-09-30T21:00:00Z' },
    })
    abrir()
    const novoOnSave = vi.fn<(open: OpenReschedule | null) => void>()
    rerender({ onSave: novoOnSave })

    expect(novoOnSave).not.toHaveBeenCalled()
    expect(onSave).toHaveBeenCalledTimes(2)
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ openedFor: missao.deadline }))
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
  })

  it('guardado com o prazo atual, a montagem nao descarta nada', () => {
    expect(renderForm({ saved: guardado }).onSave).not.toHaveBeenCalled()
  })

  it('sem nada guardado, a montagem nao descarta nada', () => {
    expect(renderForm().onSave).not.toHaveBeenCalled()
  })

  it('abrir e cada mudanca guardam o reagendamento aberto; fechar o descarta', () => {
    vi.spyOn(Date, 'now').mockReturnValue(5_000)
    const { onSave } = renderForm()
    abrir()
    expect(onSave).toHaveBeenLastCalledWith({
      openedFor: missao.deadline,
      openedAtMs: 5_000,
      draft: { civil: '2026-10-02T18:00', reason: null, originalDeadline: missao.deadline },
    })

    fireEvent.change(campo(), { target: { value: '2026-10-05T18:00' } })
    fireEvent.click(screen.getByLabelText('Falta de tempo'))

    expect(onSave).toHaveBeenLastCalledWith({
      openedFor: missao.deadline,
      openedAtMs: 5_000,
      draft: {
        civil: '2026-10-05T18:00',
        reason: 'falta_de_tempo',
        originalDeadline: missao.deadline,
      },
    })
    fireEvent.click(toggle())
    expect(onSave).toHaveBeenLastCalledWith(null)
    expect(onSave).toHaveBeenCalledTimes(4)
    vi.restoreAllMocks()
  })

  it('com a chave retida para o MESMO rascunho, oferece "Tentar de novo" mesmo sem a falha (remontou)', () => {
    renderForm({ saved: guardado, pendingRetry: guardado.draft })

    expect(salvar()).toHaveTextContent('Tentar de novo')
    expect(screen.getByTestId('reschedule-retry-notice')).toBeInTheDocument()
    expect(screen.queryByTestId('reschedule-error')).not.toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('Falta de tempo'))

    expect(salvar()).toHaveTextContent('Salvar novo prazo')
  })
})

describe('RescheduleForm: a janela do prazo (pendencia 26)', () => {
  // So o `Date` e falso: os timers do React seguem reais. 15:00Z e 12:00 em SP.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-10T15:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function escolher(civil: string) {
    abrir()
    fireEvent.change(campo(), { target: { value: civil } })
    fireEvent.click(screen.getByTestId('reschedule-reason-dificuldade'))
  }

  it('com o formulário aberto por cinco horas, aceita prazo dentro do teto atual', () => {
    vi.setSystemTime(new Date('2026-12-01T13:00:00Z'))
    const { onSubmit } = renderForm()
    abrir()
    vi.setSystemTime(new Date('2026-12-01T18:00:00Z'))

    fireEvent.focus(campo())

    expect(campo()).toHaveAttribute('max', '2027-12-01T15:00')
    fireEvent.change(campo(), { target: { value: '2027-12-01T14:00' } })
    fireEvent.click(screen.getByTestId('reschedule-reason-falta_de_tempo'))
    expect(salvar()).toBeEnabled()
    expect(screen.queryByTestId('reschedule-blocked')).not.toBeInTheDocument()
    fireEvent.click(salvar())
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({
      civil: '2027-12-01T14:00',
      reason: 'falta_de_tempo',
      originalDeadline: '2026-10-02T21:00:00Z',
    })
  })

  it.each(['prazo', 'motivo'] as const)(
    'atualiza o teto ao editar %s depois de cinco horas, sem depender de foco',
    (interaction) => {
      vi.setSystemTime(new Date('2026-12-01T13:00:00Z'))
      const { onSave } = renderForm()
      abrir()
      if (interaction === 'prazo') {
        fireEvent.click(screen.getByTestId('reschedule-reason-falta_de_tempo'))
      } else {
        fireEvent.change(campo(), { target: { value: '2027-12-01T14:00' } })
      }
      vi.setSystemTime(new Date('2026-12-01T18:00:00Z'))

      if (interaction === 'prazo') {
        fireEvent.change(campo(), { target: { value: '2027-12-01T14:00' } })
      } else {
        fireEvent.click(screen.getByTestId('reschedule-reason-falta_de_tempo'))
      }

      expect(campo()).toHaveAttribute('max', '2027-12-01T15:00')
      expect(salvar()).toBeEnabled()
      expect(onSave.mock.lastCall?.[0]).toMatchObject({
        openedAtMs: Date.parse('2026-12-01T13:00:00Z'),
        draft: {
          civil: '2027-12-01T14:00',
          reason: 'falta_de_tempo',
          originalDeadline: '2026-10-02T21:00:00Z',
        },
      })
    },
  )

  it('reamostra a hora no clique Salvar e preserva o rascunho se o teto recuar', () => {
    vi.setSystemTime(new Date('2026-12-01T13:00:00Z'))
    const { onSubmit, onSave } = renderForm()
    abrir()
    fireEvent.change(campo(), { target: { value: '2027-12-01T09:00' } })
    fireEvent.click(screen.getByTestId('reschedule-reason-falta_de_tempo'))
    expect(salvar()).toBeEnabled()
    const writes = onSave.mock.calls.length
    vi.setSystemTime(new Date('2026-12-01T11:00:00Z'))

    fireEvent.click(salvar())

    expect(onSubmit).not.toHaveBeenCalled()
    expect(campo()).toHaveAttribute('max', '2027-12-01T08:00')
    expect(campo()).toHaveValue('2027-12-01T09:00')
    expect(screen.getByTestId('reschedule-reason-falta_de_tempo')).toBeChecked()
    expect(screen.getByTestId('reschedule-blocked')).toHaveTextContent(
      'O novo prazo pode ser no máximo 365 dias a partir de agora.',
    )
    expect(onSave).toHaveBeenCalledTimes(writes)
  })

  it.each([
    ['2027-12-01T15:00', true],
    ['2027-12-01T15:01', false],
  ] as const)('no teto atualizado, %s é permitido=%s', (civil, allowed) => {
    vi.setSystemTime(new Date('2026-12-01T13:00:00Z'))
    const { onSubmit } = renderForm()
    abrir()
    vi.setSystemTime(new Date('2026-12-01T18:00:00Z'))
    fireEvent.change(campo(), { target: { value: civil } })
    fireEvent.click(screen.getByTestId('reschedule-reason-falta_de_tempo'))

    if (allowed) {
      expect(salvar()).toBeEnabled()
      expect(screen.queryByTestId('reschedule-blocked')).not.toBeInTheDocument()
    } else {
      expect(salvar()).toBeDisabled()
      expect(screen.getByTestId('reschedule-blocked')).toHaveTextContent(
        'O novo prazo pode ser no máximo 365 dias a partir de agora.',
      )
    }
    fireEvent.click(salvar())
    expect(onSubmit).toHaveBeenCalledTimes(allowed ? 1 : 0)
    if (allowed) {
      expect(onSubmit).toHaveBeenCalledWith({
        civil: '2027-12-01T15:00',
        reason: 'falta_de_tempo',
        originalDeadline: '2026-10-02T21:00:00Z',
      })
    }
  })

  it('focar o prazo restaurado atualiza a janela sem salvar ou enviar o rascunho', () => {
    vi.setSystemTime(new Date('2026-12-01T18:00:00Z'))
    const { onSave, onSubmit } = renderForm({
      saved: {
        openedFor: missao.deadline,
        openedAtMs: Date.parse('2026-12-01T13:00:00Z'),
        draft: {
          civil: '2027-12-01T14:00',
          reason: 'falta_de_tempo',
          originalDeadline: missao.deadline,
        },
      },
    })
    expect(campo()).toHaveAttribute('max', '2027-12-01T10:00')

    fireEvent.focus(campo())

    expect(campo()).toHaveAttribute('max', '2027-12-01T15:00')
    expect(campo()).toHaveValue('2027-12-01T14:00')
    expect(screen.getByTestId('reschedule-reason-falta_de_tempo')).toBeChecked()
    expect(salvar()).toBeEnabled()
    expect(onSave).not.toHaveBeenCalled()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('o campo vai de agora a agora+365 dias, na hora civil de Sao Paulo', () => {
    renderForm()
    abrir()
    expect(campo()).toHaveAttribute('min', '2026-11-10T12:00')
    expect(campo()).toHaveAttribute('max', '2027-11-10T12:00')
  })

  it('o ultimo minuto da janela (agora+365 dias) sai', () => {
    const { onSubmit } = renderForm()
    escolher('2027-11-10T12:00')
    expect(salvar()).toBeEnabled()
    expect(screen.queryByTestId('reschedule-blocked')).not.toBeInTheDocument()
    fireEvent.click(salvar())
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ civil: '2027-11-10T12:00', reason: 'dificuldade' }),
    )
  })

  it('um minuto depois da janela fica desabilitado, com o porque em texto', () => {
    const { onSubmit } = renderForm()
    escolher('2027-11-10T12:01')
    expect(salvar()).toBeDisabled()
    expect(screen.getByTestId('reschedule-blocked')).toHaveTextContent(
      'O novo prazo pode ser no máximo 365 dias a partir de agora.',
    )
    fireEvent.click(salvar())
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('a janela parte de quando o disclosure abriu: reabrir um dia depois a desloca', () => {
    renderForm()
    abrir()
    fireEvent.click(toggle())
    vi.setSystemTime(new Date('2026-11-11T15:00:00Z'))
    abrir()
    expect(campo()).toHaveAttribute('min', '2026-11-11T12:00')
    expect(campo()).toHaveAttribute('max', '2027-11-11T12:00')
  })

  it('marca o prazo com aria-readonly quando ActivityPort esta congelado', () => {
    const frozenSnapshot = Object.freeze({ revision: 1, busy: false, frozen: true })
    renderWithI18n(
      <ActivityProvider
        value={{
          getSnapshot: () => frozenSnapshot,
          subscribe: () => () => undefined,
          tryStart: () => null,
          tryFreeze: () => null,
        }}
      >
        <RescheduleForm
          mission={missao}
          disabled={true}
          failure={null}
          saved={{
            openedFor: missao.deadline,
            openedAtMs: Date.now(),
            draft: {
              civil: '2026-10-05T18:00',
              reason: 'dificuldade',
              originalDeadline: missao.deadline,
            },
          }}
          pendingRetry={null}
          onSubmit={vi.fn()}
          onSave={vi.fn()}
          describedBy="m-7"
        />
      </ActivityProvider>,
    )
    expect(campo()).toHaveAttribute('aria-readonly', 'true')
  })
})
