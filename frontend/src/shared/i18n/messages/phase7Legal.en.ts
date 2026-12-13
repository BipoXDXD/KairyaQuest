export const phase7LegalEn = {
  'legal.nav.label': 'Legal pages navigation',
  'legal.nav.backToLogin': 'Back to sign in',
  'legal.nav.backToApp': 'Back to app',
  'legal.nav.privacy': 'Privacy Policy',
  'legal.nav.terms': 'Terms of Use',
  'legal.footer.navLabel': 'Legal documents',
  'legal.updated': 'Last updated: December 12, 2026.',
  'legal.contact.title': 'Contact and privacy requests (LGPD)',
  'legal.contact.body':
    'You can download your data and delete your account in Account → Your data. For questions about these documents, to correct your data, or if you cannot use those options, email us at:',
  'legal.contact.email': 'avisos@kairyaquest.io',

  'legal.privacy.title': 'Privacy Policy',
  'legal.privacy.intro':
    'KairyaQuest is an independent educational RPG study platform. This policy explains what data we collect, why we use it, and how you stay in control.',
  'legal.privacy.section.data.title': '1. Data we collect',
  'legal.privacy.section.data.p1':
    'Account data: we store your email address, display name, preferred locale, and, when signing up with a password, an Argon2 password hash. When signing in with Google OAuth, we receive only your Google account identifier (sub), verified email address, and display name to authenticate and link your account.',
  'legal.privacy.section.data.p2':
    'Study history: we store your missions, focus timers, weekly plans, subjects, flashcard decks and cards, review logs, study journal entries, and conversations with Kairya.',
  'legal.privacy.section.data.feedback':
    'Feedback: We store the text, the screen you wrote from, and the date. A copy reaches our email, identified by your account number. Your chat with Kairya is not included. Deleting your account erases the text from the app, but not the copy already received: ask for that at avisos@kairyaquest.io.',
  'legal.privacy.section.google.title': '2. Google OAuth user data policy',
  'legal.privacy.section.google.p1':
    'KairyaQuest’s use and transfer of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. Data received from Google is used strictly to authenticate your account, is never sold, is never shared for advertising, and is never used to train external AI models.',
  'legal.privacy.section.services.title': '3. External processors and local storage',
  'legal.privacy.section.services.p1':
    'AI tutoring (Groq Free): when you send a message to Kairya or request flashcard suggestions, only the prompts you submit and the study context needed for the request are sent to Groq’s inference API (model openai/gpt-oss-20b) to generate educational responses. When you request a mission evaluation, its instructions and completion criterion, and the text and link you submitted, are also sent to Groq. Avoid including sensitive personal data in tutoring prompts.',
  'legal.privacy.section.services.p2':
    'Zoho Mail sends the confirmation, password, deletion, and unused-account notice emails, and receives the feedback you send us.',
  'legal.privacy.section.services.p3':
    'Local offline storage (IndexedDB): downloaded flashcard decks, local drafts, pending offline reviews, and read-only copies of what you opened, such as the journal and the weekly summary, are stored in your browser’s IndexedDB scoped to your session and cleared when you sign out in this browser.',
  'legal.privacy.section.rights.title': '4. Your rights (LGPD)',
  'legal.privacy.section.rights.p1':
    'Under Brazil’s General Data Protection Law (LGPD, Law No. 13.709/2018) and applicable privacy laws, you have the right to confirm processing, access your data, request correction of incomplete or inaccurate records, request deletion of your account and associated data, and request portability of your study history. You can download your data and delete your account in the app, as described below, or email avisos@kairyaquest.io.',
  'legal.privacy.section.rights.p2':
    'Download your data: in Account → Your data, you can download a JSON file with your profile, missions, subjects, flashcards, practice tests, progress, and conversations with Kairya. Unsent drafts and reviews on the device are not included in the file.',
  'legal.privacy.section.rights.p3':
    'Delete account: in Account → Your data, you can request deletion. We send a link to your account email, valid for 30 minutes, and your account stays active until you open the link and confirm. Once you confirm, your account and study history are erased immediately from the live database. Backups follow the retention periods in section 5. Deletion is permanent and has no grace period.',
  'legal.privacy.section.retention.title': '5. Retention periods and what remains after deletion',
  'legal.privacy.section.retention.inactivity':
    'Unused accounts: If you go 12 months without signing in, we delete your account and everything in it. Before that, we send two emails: one 30 days and one 7 days ahead. Signing in once cancels the deletion. Sign-ups without a confirmed email are deleted after 7 days.',
  'legal.privacy.section.retention.p1':
    'Backups: copies may retain the data for up to 7 months. Those kept outside our server are encrypted. All are used only for disaster recovery and are then discarded.',
  'legal.privacy.section.retention.p2':
    'Deletion record: we keep a record that a deletion took place, with no name, email, or content, for 8 months. It lets us recognize a repeated confirmation and reapply the deletion if a backup is restored. The internal account number, with no name or email, may also appear in the server’s technical logs until newer ones replace them.',
  'legal.privacy.section.retention.p3':
    'Other devices: we cannot remotely erase what was saved in other browsers where you used the account. There, offline data is locked within 24 hours, but it is erased only when you clear the site data.',

  'legal.terms.title': 'Terms of Use',
  'legal.terms.intro':
    'By creating an account or using KairyaQuest, an independent educational RPG study platform, you agree to the terms described below.',
  'legal.terms.section.account.title': '1. Account, access, and acceptable use',
  'legal.terms.section.account.p1':
    'You are responsible for keeping your login credentials or linked Google account secure and for providing a valid email address for verification and recovery. You may not use the service for unlawful purposes, abusive automation, unauthorized scraping, or attempts to bypass usage limits or security controls.',
  'legal.terms.section.ai.title': '2. Educational scope and AI tutoring',
  'legal.terms.section.ai.p1':
    'Kairya’s tutoring responses and flashcard suggestions are powered by Groq Free (openai/gpt-oss-20b), with a limit of up to 6 requests per day per account. All output is for educational study support only; you remain responsible for verifying critical academic material against authoritative sources.',
  'legal.terms.section.offline.title': '3. Offline mode and availability',
  'legal.terms.section.offline.p1':
    'Offline drafts and flashcard reviews remain stored locally in your device’s IndexedDB until you synchronize them once back online. Signing out or deleting your account in this browser erases anything not yet synchronized. Essential transactional emails, including email verification, password recovery, account deletion confirmation, and the unused-account notice, are delivered via Zoho Mail. We may update or refine platform features for maintenance, security, and ongoing improvement.',
  'legal.terms.section.changes.title': '4. Changes and contact',
  'legal.terms.section.changes.p1':
    'These Terms of Use and our Privacy Policy may be updated periodically, with the latest revision date displayed on this page. Questions, notices, or account requests can be sent to avisos@kairyaquest.io.',
} as const
