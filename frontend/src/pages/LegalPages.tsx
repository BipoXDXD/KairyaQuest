import { useId, type MouseEvent, type ReactElement } from 'react'
import { navigate } from '../app/navigationStore'
import { APP_PATHS } from '../app/routes'
import type { MessageKey } from '../shared/i18n/catalog'
import { useT } from '../shared/i18n/useT'
import { ART, LanguageSwitcher, Panel } from '../shared/ui'
import { shouldInterceptLinkClick } from '../shared/ui/linkNavigation'
import { LEGAL_HEADING_ID } from './headings'

export interface LegalPageProps {
  authenticated?: boolean
  onNavigate?: (path: string) => void
}

interface LegalSection {
  readonly id: string
  readonly titleKey: MessageKey
  readonly paragraphs: readonly MessageKey[]
}

const PRIVACY_SECTIONS: readonly LegalSection[] = [
  {
    id: 'privacy-data',
    titleKey: 'legal.privacy.section.data.title',
    paragraphs: [
      'legal.privacy.section.data.p1',
      'legal.privacy.section.data.p2',
      'legal.privacy.section.data.quizzes',
      'legal.privacy.section.data.feedback',
    ],
  },
  {
    id: 'privacy-google',
    titleKey: 'legal.privacy.section.google.title',
    paragraphs: ['legal.privacy.section.google.p1'],
  },
  {
    id: 'privacy-services',
    titleKey: 'legal.privacy.section.services.title',
    paragraphs: [
      'legal.privacy.section.services.p1',
      'legal.privacy.section.services.conversation',
      'legal.privacy.section.services.p2',
      'legal.privacy.section.services.p3',
      'legal.privacy.section.services.reminders',
    ],
  },
  {
    id: 'privacy-rights',
    titleKey: 'legal.privacy.section.rights.title',
    paragraphs: [
      'legal.privacy.section.rights.p1',
      'legal.privacy.section.rights.p2',
      'legal.privacy.section.rights.p3',
    ],
  },
  {
    id: 'privacy-retention',
    titleKey: 'legal.privacy.section.retention.title',
    paragraphs: [
      'legal.privacy.section.retention.inactivity',
      'legal.privacy.section.retention.p1',
      'legal.privacy.section.retention.p2',
      'legal.privacy.section.retention.p3',
    ],
  },
]

const TERMS_SECTIONS: readonly LegalSection[] = [
  {
    id: 'terms-account',
    titleKey: 'legal.terms.section.account.title',
    paragraphs: ['legal.terms.section.account.p1'],
  },
  {
    id: 'terms-ai',
    titleKey: 'legal.terms.section.ai.title',
    paragraphs: ['legal.terms.section.ai.p1'],
  },
  {
    id: 'terms-offline',
    titleKey: 'legal.terms.section.offline.title',
    paragraphs: ['legal.terms.section.offline.p1'],
  },
  {
    id: 'terms-changes',
    titleKey: 'legal.terms.section.changes.title',
    paragraphs: ['legal.terms.section.changes.p1'],
  },
]

interface LegalDocumentLayoutProps {
  testId: string
  titleKey: MessageKey
  introKey: MessageKey
  sections: readonly LegalSection[]
  authenticated: boolean
  otherHref: string
  otherLabelKey: MessageKey
  onNavigate: (path: string) => void
}

function LegalDocumentLayout({
  testId,
  titleKey,
  introKey,
  sections,
  authenticated,
  otherHref,
  otherLabelKey,
  onNavigate,
}: LegalDocumentLayoutProps): ReactElement {
  const t = useT()
  const contactTitleId = useId()
  const backHref = authenticated ? APP_PATHS.headquarters : APP_PATHS.login
  const backLabelKey: MessageKey = authenticated ? 'legal.nav.backToApp' : 'legal.nav.backToLogin'

  function handleNavigation(path: string) {
    return (event: MouseEvent<HTMLAnchorElement>) => {
      if (shouldInterceptLinkClick(event)) {
        event.preventDefault()
        onNavigate(path)
      }
    }
  }

  return (
    <div data-testid={testId} className="min-h-screen bg-bg-canvas text-text-primary">
      <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-4 py-8 lg:px-8">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border-subtle pb-4">
          <div className="flex items-center gap-3">
            <img
              src={ART.kairya.avatar}
              alt=""
              width={48}
              height={48}
              className="size-12 shrink-0 rounded-ui border border-border-subtle bg-bg-surface object-cover"
            />
            <div>
              <p className="text-sm font-bold text-action-primary">{t('shell.brand.name')}</p>
              <h1
                id={LEGAL_HEADING_ID}
                tabIndex={-1}
                className="rounded-ui font-display text-2xl text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring lg:text-3xl"
              >
                {t(titleKey)}
              </h1>
            </div>
          </div>
          <LanguageSwitcher persistToServer={false} />
        </header>

        <nav
          aria-label={t('legal.nav.label')}
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <a
            href={backHref}
            onClick={handleNavigation(backHref)}
            className="inline-flex min-h-11 items-center rounded-ui border border-border-strong px-4 font-bold text-text-primary hover:border-text-primary hover:bg-bg-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t(backLabelKey)}
          </a>
          <a
            href={otherHref}
            onClick={handleNavigation(otherHref)}
            className="inline-flex min-h-11 items-center rounded-ui px-2 text-sm font-bold text-action-primary underline underline-offset-4 hover:text-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
          >
            {t(otherLabelKey)}
          </a>
        </nav>

        <Panel elevation="surface">
          <div className="flex flex-col gap-2">
            <p className="text-base text-text-primary">{t(introKey)}</p>
            <p className="text-sm text-text-muted">{t('legal.updated')}</p>
          </div>
        </Panel>

        {sections.map((section) => {
          const sectionHeadingId = `legal-section-${section.id}`
          return (
            <Panel
              key={section.id}
              as="section"
              aria-labelledby={sectionHeadingId}
              elevation="surface"
            >
              <div className="flex flex-col gap-3">
                <h2 id={sectionHeadingId} className="font-display text-xl text-text-primary">
                  {t(section.titleKey)}
                </h2>
                {section.paragraphs.map((paragraphKey) => (
                  <p key={paragraphKey} className="text-sm text-text-muted">
                    {t(paragraphKey)}
                  </p>
                ))}
              </div>
            </Panel>
          )
        })}

        <Panel as="section" aria-labelledby={contactTitleId} elevation="raised">
          <div className="flex flex-col items-start gap-2">
            <h2 id={contactTitleId} className="font-display text-xl text-text-primary">
              {t('legal.contact.title')}
            </h2>
            <p className="text-sm text-text-muted">{t('legal.contact.body')}</p>
            <a
              href="mailto:avisos@kairyaquest.io"
              className="inline-flex min-h-11 items-center rounded-ui px-2 text-sm font-bold text-action-primary underline underline-offset-4 hover:text-action-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              {t('legal.contact.email')}
            </a>
          </div>
        </Panel>
      </main>
    </div>
  )
}

/** Política de Privacidade pública e bilíngue do KairyaQuest. */
export function PrivacyPolicyPage({
  authenticated = false,
  onNavigate = navigate,
}: LegalPageProps = {}): ReactElement {
  return (
    <LegalDocumentLayout
      testId="privacy-page"
      titleKey="legal.privacy.title"
      introKey="legal.privacy.intro"
      sections={PRIVACY_SECTIONS}
      authenticated={authenticated}
      otherHref={APP_PATHS.terms}
      otherLabelKey="legal.nav.terms"
      onNavigate={onNavigate}
    />
  )
}

/** Termos de Uso públicos e bilíngues do KairyaQuest. */
export function TermsOfUsePage({
  authenticated = false,
  onNavigate = navigate,
}: LegalPageProps = {}): ReactElement {
  return (
    <LegalDocumentLayout
      testId="terms-page"
      titleKey="legal.terms.title"
      introKey="legal.terms.intro"
      sections={TERMS_SECTIONS}
      authenticated={authenticated}
      otherHref={APP_PATHS.privacy}
      otherLabelKey="legal.nav.privacy"
      onNavigate={onNavigate}
    />
  )
}
