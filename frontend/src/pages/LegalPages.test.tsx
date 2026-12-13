import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_PATHS } from '../app/routes'
import { renderWithI18n } from '../test/i18n'
import { LEGAL_HEADING_ID } from './headings'
import { PrivacyPolicyPage, TermsOfUsePage } from './LegalPages'

describe('LegalPages', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', APP_PATHS.privacy)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('PrivacyPolicyPage renderiza conteudo completo, contato LGPD e botao voltar ao login quando anonimo', () => {
    const onNavigate = vi.fn()
    renderWithI18n(<PrivacyPolicyPage authenticated={false} onNavigate={onNavigate} />)

    expect(screen.getByTestId('privacy-page')).toBeVisible()
    const heading = screen.getByRole('heading', { level: 1, name: 'Política de Privacidade' })
    expect(heading).toHaveAttribute('id', LEGAL_HEADING_ID)
    expect(heading).toHaveAttribute('tabindex', '-1')

    expect(screen.getByText(/Google API Services User Data Policy/)).toBeVisible()
    expect(screen.getByText(/Groq Free/)).toBeVisible()
    expect(screen.getByText(/openai\/gpt-oss-20b/)).toBeVisible()
    expect(screen.getByText(/Zoho Mail/)).toBeVisible()
    expect(screen.getByText(/IndexedDB/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'avisos@kairyaquest.io' })).toHaveAttribute(
      'href',
      'mailto:avisos@kairyaquest.io',
    )

    const backLink = screen.getByRole('link', { name: 'Voltar ao login' })
    expect(backLink).toHaveAttribute('href', APP_PATHS.login)
    expect(backLink.className).toContain('min-h-11')

    // Clique com modificador nao chama onNavigate
    fireEvent.click(backLink, { metaKey: true })
    expect(onNavigate).not.toHaveBeenCalled()

    // Clique primario navega para login e para /terms
    fireEvent.click(backLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.login)

    const termsLink = screen.getByRole('link', { name: 'Termos de Uso' })
    expect(termsLink).toHaveAttribute('href', APP_PATHS.terms)
    fireEvent.click(termsLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.terms)
  })

  it.each([
    [
      'pt-BR',
      /Quando você pede a avaliação de uma missão, as instruções e o critério dela, e o texto e o link que você entregou, também são enviados à Groq\./,
    ],
    [
      'en',
      /When you request a mission evaluation, its instructions and completion criterion, and the text and link you submitted, are also sent to Groq\./,
    ],
  ] as const)(
    'a política em %s diz que pedir avaliação envia a missão e a entrega à Groq',
    (locale, text) => {
      renderWithI18n(<PrivacyPolicyPage authenticated={false} onNavigate={vi.fn()} />, { locale })
      expect(screen.getByText(text)).toBeVisible()
    },
  )

  it.each([
    [
      'pt-BR',
      [
        /lembrete.*opcional/i,
        /Google, Apple, Mozilla ou Microsoft/,
        /criptografado/,
        /mostra só o tipo de pendência e quantidades/,
        /endereço e as chaves de criptografia/,
        /a plataforma e as datas de ativação e do último uso/,
        /até você desligar.*30 dias sem abrir/,
        /O horário escolhido fica na sua conta/,
        /Conta, Preferências da Kairya, Lembretes/,
      ],
    ],
    [
      'en',
      [
        /reminders.*optional/i,
        /Google, Apple, Mozilla or Microsoft/,
        /encrypted/,
        /shows only the type of pending item and counts/,
        /address and encryption keys/,
        /the platform, and the dates it was turned on and last used/,
        /until you turn it off.*30 days without opening/,
        /The time you choose stays in your account/,
        /Account, Kairya preferences, Reminders/,
      ],
    ],
  ] as const)('a política em %s descreve os lembretes junto aos serviços', (locale, facts) => {
    const { container } = renderWithI18n(
      <PrivacyPolicyPage authenticated={false} onNavigate={vi.fn()} />,
      { locale },
    )
    const services = container.querySelector('[aria-labelledby="legal-section-privacy-services"]')
    const paragraph = [...(services?.querySelectorAll('p') ?? [])].at(-1)
    for (const fact of facts) expect(paragraph).toHaveTextContent(fact)
  })

  it.each([
    {
      locale: 'pt-BR',
      section: '1. Dados coletados',
      paragraph:
        'Nos simulados, guardamos uma cópia das perguntas e dos gabaritos, as respostas que você escreveu e as suas marcações. Os textos são apagados 30 dias depois da conclusão, ou na hora se você descartar o simulado; ficam só os números. Para a Groq vão apenas o nome da matéria, a data e as contagens, quando você conversa com a Kairya.',
      exported: /arquivo JSON com perfil, missões, matérias, flashcards, simulados, progresso/,
    },
    {
      locale: 'en',
      section: '1. Data we collect',
      paragraph:
        'For practice tests, we keep a copy of the questions and answers, the responses you wrote and your marks. The texts are deleted 30 days after you complete the test, or right away if you discard it; only the numbers remain. Groq receives just the subject name, the date and the counts, when you chat with Kairya.',
      exported:
        /JSON file with your profile, missions, subjects, flashcards, practice tests, progress/,
    },
  ] as const)(
    'a política diz o que o simulado guarda, por quanto tempo e o que vai à Groq, em $locale',
    ({ locale, section, paragraph, exported }) => {
      renderWithI18n(<PrivacyPolicyPage />, { locale })
      expect(
        within(screen.getByRole('region', { name: section })).getByText(paragraph),
      ).toBeVisible()
      expect(screen.getByText(exported)).toBeVisible()
    },
  )

  it.each([
    {
      locale: 'pt-BR',
      services: '3. Processadores externos e armazenamento local',
      groq: /^Tutoria com IA \(Groq Free\)/,
      paragraph:
        'Quando você conversa com a Kairya, também enviamos à Groq seus números de estudo (como minutos de foco, missões, cartões revisados e retenção), os títulos das missões recentes e o texto das avaliações. A conversa não envia a resposta que você entregou, mas o texto da avaliação pode citar um trecho dela.',
      evaluation: 'Quando você pede a avaliação de uma missão,',
    },
    {
      locale: 'en',
      services: '3. External processors and local storage',
      groq: /^AI tutoring \(Groq Free\)/,
      paragraph:
        'When you chat with Kairya, we also send Groq your study numbers (such as focus minutes, missions, reviewed cards and retention), the titles of your recent missions and the text of your evaluations. The chat does not send the answer you submitted, but the evaluation text may quote part of it.',
      evaluation: 'When you request a mission evaluation,',
    },
  ] as const)(
    'logo depois da Groq, a política diz que a conversa leva os números de estudo, em $locale',
    ({ locale, services, groq, paragraph, evaluation }) => {
      renderWithI18n(<PrivacyPolicyPage />, { locale })

      const section = screen.getByRole('region', { name: services })
      expect(within(section).getByText(groq).nextElementSibling).toHaveTextContent(paragraph)
      // Os dois avisos convivem, e cada um aparece uma vez só.
      const page = screen.getByTestId('privacy-page').textContent
      expect(page.split(paragraph)).toHaveLength(2)
      expect(page.split(evaluation)).toHaveLength(2)
    },
  )

  it.each([
    ['pt-BR', /cópias de leitura do que você abriu, como o diário e o resumo da semana/],
    ['en', /read-only copies of what you opened, such as the journal and the weekly summary/],
  ] as const)(
    'a política em %s inclui as cópias de leitura no que fica no IndexedDB',
    (locale, text) => {
      renderWithI18n(<PrivacyPolicyPage />, { locale })
      expect(screen.getByText(text)).toHaveTextContent('IndexedDB')
    },
  )

  it('TermsOfUsePage renderiza em ingles e exibe Voltar ao aplicativo quando autenticado', () => {
    const onNavigate = vi.fn()
    renderWithI18n(<TermsOfUsePage authenticated onNavigate={onNavigate} />, { locale: 'en' })

    expect(screen.getByTestId('terms-page')).toBeVisible()
    expect(screen.getByRole('heading', { level: 1, name: 'Terms of Use' })).toBeVisible()
    expect(screen.getByText(/Groq Free \(openai\/gpt-oss-20b\)/)).toBeVisible()
    expect(screen.getByText(/Zoho Mail/)).toBeVisible()
    expect(screen.getByText(/IndexedDB/)).toBeVisible()

    const backLink = screen.getByRole('link', { name: 'Back to app' })
    expect(backLink).toHaveAttribute('href', APP_PATHS.headquarters)
    fireEvent.click(backLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.headquarters)

    const privacyLink = screen.getByRole('link', { name: 'Privacy Policy' })
    expect(privacyLink).toHaveAttribute('href', APP_PATHS.privacy)
    fireEvent.click(privacyLink)
    expect(onNavigate).toHaveBeenCalledWith(APP_PATHS.privacy)
  })

  it('alterna idioma localmente sem enviar PATCH /api/me e usa defaults ao omitir props', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    renderWithI18n(<PrivacyPolicyPage />)

    fireEvent.click(screen.getByRole('button', { name: 'EN, English' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy Policy' })).toBeVisible()
    expect(fetchSpy).not.toHaveBeenCalled()

    // Default onNavigate navega diretamente via navigationStore
    fireEvent.click(screen.getByRole('link', { name: 'Terms of Use' }))
    expect(window.location.pathname).toBe(APP_PATHS.terms)

    cleanup()
    renderWithI18n(<TermsOfUsePage />)
    expect(screen.getByRole('link', { name: 'Voltar ao login' })).toHaveAttribute(
      'href',
      APP_PATHS.login,
    )
  })

  it.each([
    {
      locale: 'pt-BR',
      path: 'Conta → Seus dados',
      rights: '4. Seus direitos (LGPD)',
      retention: '5. Prazos e o que permanece após a exclusão',
      services: '3. Processadores externos e armazenamento local',
      download: /baixar.*JSON/,
      link: /30 minutos/,
      final: /definitiva e não tem período de carência/,
      data: '1. Dados coletados',
      conversations: /conversas com a Kairya/,
      backups: /até 7 meses.*fora do nosso servidor são criptografadas.*recuperação de desastre/,
      record: /sem nome, e-mail ou conteúdo, por 8 meses/,
      logs: /O número interno da conta, sem nome nem e-mail, também pode aparecer nos registros técnicos do servidor até eles serem substituídos por novos\./,
      devices: /até 24 horas.*limpar os dados do site/,
      email: /Zoho Mail.*senha, exclusão e aviso/,
      updated: 'Última atualização: 12 de dezembro de 2026.',
    },
    {
      locale: 'en',
      path: 'Account → Your data',
      rights: '4. Your rights (LGPD)',
      retention: '5. Retention periods and what remains after deletion',
      services: '3. External processors and local storage',
      download: /download.*JSON/,
      link: /30 minutes/,
      final: /permanent and has no grace period/,
      data: '1. Data we collect',
      conversations: /conversations with Kairya/,
      backups: /up to 7 months.*outside our server are encrypted.*disaster recovery/,
      record: /no name, email, or content, for 8 months/,
      logs: /The internal account number, with no name or email, may also appear in the server’s technical logs until newer ones replace them\./,
      devices: /within 24 hours.*clear the site data/,
      email: /Zoho Mail.*password, deletion, and/,
      updated: 'Last updated: December 12, 2026.',
    },
  ] as const)(
    'PrivacyPolicyPage informa os caminhos e os prazos da exclusao em $locale',
    ({ locale, path, ...expected }) => {
      renderWithI18n(<PrivacyPolicyPage />, { locale })

      expect(screen.getByRole('region', { name: expected.data })).toHaveTextContent(
        expected.conversations,
      )

      const rights = screen.getByRole('region', { name: expected.rights })
      expect(rights).toHaveTextContent(path)
      expect(rights).toHaveTextContent(expected.download)
      expect(rights).toHaveTextContent(expected.link)
      expect(rights).toHaveTextContent(expected.final)
      expect(rights).toHaveTextContent('avisos@kairyaquest.io')

      const retention = screen.getByRole('region', { name: expected.retention })
      expect(retention).toHaveTextContent(expected.backups)
      expect(retention).toHaveTextContent(expected.record)
      expect(retention).toHaveTextContent(expected.logs)
      expect(retention).toHaveTextContent(expected.devices)

      expect(screen.getByRole('region', { name: expected.services })).toHaveTextContent(
        expected.email,
      )
      expect(screen.getByText(expected.updated)).toBeVisible()
    },
  )

  it.each([
    {
      locale: 'pt-BR',
      scope: /apagados na hora do banco de dados em uso\. As cópias de segurança.*seção 5\./,
      overclaim: /apagados do servidor/,
    },
    {
      locale: 'en',
      scope: /erased immediately from the live database\. Backups.*section 5\./,
      overclaim: /erased from the server/,
    },
  ] as const)(
    'a exclusao imediata vale so para o banco em uso, e nao para as copias, em $locale',
    ({ locale, scope, overclaim }) => {
      renderWithI18n(<PrivacyPolicyPage />, { locale })

      const page = screen.getByTestId('privacy-page')
      expect(page).toHaveTextContent(scope)
      expect(page).not.toHaveTextContent(overclaim)
    },
  )

  it.each([
    {
      locale: 'pt-BR',
      retention: '5. Prazos e o que permanece após a exclusão',
      inactivity:
        'Se você ficar 12 meses sem entrar, apagamos a conta e tudo o que está nela. Antes disso, enviamos dois e-mails: um com 30 e outro com 7 dias de antecedência. Entrar uma vez cancela a exclusão. Cadastros sem e-mail confirmado são apagados depois de 7 dias.',
      services: '3. Processadores externos e armazenamento local',
      zoho: 'O Zoho Mail envia os e-mails de confirmação, senha, exclusão e aviso de conta sem uso, e recebe as opiniões que você nos manda.',
      oldZoho: /exclusivamente para enviar mensagens/,
      data: '1. Dados coletados',
      feedback:
        'Guardamos o texto, a tela de onde você escreveu e a data. Uma cópia chega ao nosso e-mail, identificada pelo número da sua conta. A conversa com a Kairya não vai junto. Excluir a conta apaga o texto do app, mas não a cópia já recebida: peça por avisos@kairyaquest.io.',
      daily: /até 6 pedidos por dia/,
      notice: /aviso de conta sem uso/,
    },
    {
      locale: 'en',
      retention: '5. Retention periods and what remains after deletion',
      inactivity:
        'If you go 12 months without signing in, we delete your account and everything in it. Before that, we send two emails: one 30 days and one 7 days ahead. Signing in once cancels the deletion. Sign-ups without a confirmed email are deleted after 7 days.',
      services: '3. External processors and local storage',
      zoho: 'Zoho Mail sends the confirmation, password, deletion, and unused-account notice emails, and receives the feedback you send us.',
      oldZoho: /strictly to deliver/,
      data: '1. Data we collect',
      feedback:
        'We store the text, the screen you wrote from, and the date. A copy reaches our email, identified by your account number. Your chat with Kairya is not included. Deleting your account erases the text from the app, but not the copy already received: ask for that at avisos@kairyaquest.io.',
      daily: /up to 6 requests per day/,
      notice: /unused-account notice/,
    },
  ] as const)(
    'a política diz os prazos de conta sem uso, o Zoho e a opinião, em $locale',
    ({ locale, ...expected }) => {
      renderWithI18n(<PrivacyPolicyPage />, { locale })
      const region = (name: string) => screen.getByRole('region', { name })
      expect(region(expected.retention)).toHaveTextContent(expected.inactivity)
      expect(region(expected.services)).toHaveTextContent(expected.zoho)
      expect(region(expected.data)).toHaveTextContent(expected.feedback)
      expect(screen.getByTestId('privacy-page')).not.toHaveTextContent(expected.oldZoho)

      cleanup()
      renderWithI18n(<TermsOfUsePage />, { locale })
      const terms = screen.getByTestId('terms-page')
      expect(terms).toHaveTextContent(expected.daily)
      expect(terms).toHaveTextContent(expected.notice)
    },
  )
})
