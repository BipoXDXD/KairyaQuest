import { Button, type ButtonProps } from '../../shared/ui'

interface ActionButtonProps extends ButtonProps {
  /** O `id` do motivo pelo qual não dá para agir agora, ou `null`. */
  blockedBy: string | null
}

/** Impedido, continua alcançável pelo teclado e diz por quê, em vez de sumir do foco. */
export function ActionButton({
  blockedBy,
  onClick,
  'aria-describedby': describedBy,
  ...rest
}: ActionButtonProps) {
  if (blockedBy === null) {
    return <Button {...rest} aria-describedby={describedBy} onClick={onClick} />
  }
  const description = describedBy === undefined ? blockedBy : `${describedBy} ${blockedBy}`
  return <Button {...rest} aria-disabled aria-describedby={description} />
}
