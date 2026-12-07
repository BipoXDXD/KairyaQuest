/**
 * Rótulo da missão alvo a partir do retrato opcional gravado pelo backend,
 * caindo para `#<id>` quando `mission_instructions` não veio.
 */
export function targetMissionLabel(payload: {
  mission_id: number
  mission_instructions?: string
}): string {
  const instructions = payload.mission_instructions?.trim()
  return instructions !== undefined && instructions !== ''
    ? instructions
    : `#${String(payload.mission_id)}`
}
