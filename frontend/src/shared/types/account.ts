export type SessionScope = Readonly<{
  accountId: string
  sessionId: string
  epoch: number
  offlineUntil: string
}>

export type MeRead = {
  display_name: string
  locale: 'pt-BR' | 'en' | null
  account_id: string
  session_id: string
  email: string
  email_verified: boolean
  offline_until: string
}
export type PendingRevocationRead = {
  session_id: string
  revocation_token: string
  expires_at: string
}
export type PendingRevocation = PendingRevocationRead & { state: 'available' | 'pending' }
export type LoginRead = {
  account: MeRead
  csrf_token: string
  pending_revocation: PendingRevocationRead
}
export type SessionRead = {
  session_id: string
  created_at: string
  last_seen_at: string
  idle_expires_at: string
  expires_at: string
  current: boolean
}
