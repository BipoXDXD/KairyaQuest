import { useCallback, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Area } from './app/areas'
import { SideNav } from './app/SideNav'
import type { LanternTrailHandle } from './features/campaigns'
import { KairyaBubble } from './features/kairya'
import { TutorPanel } from './features/tutoring'
import { SoundInvite } from './shared/audio/SoundInvite'
import { useAudio } from './shared/audio/useAudio'
import { Campaigns } from './pages/Campaigns'
import { Headquarters, type HeadquartersHandle } from './pages/Headquarters'
import { CAMPAIGNS_HEADING_ID, HEADQUARTERS_HEADING_ID } from './pages/headings'

const HEADING_OF: Record<Area, string> = {
  headquarters: HEADQUARTERS_HEADING_ID,
  campaigns: CAMPAIGNS_HEADING_ID,
}

/**
 * Raiz da aplicacao -- e o roteador dela.
 *
 * O `main` unico, o `SoundInvite`, o `KairyaBubble` e o `TutorPanel` vivem na
 * raiz para manter rascunho, stream em andamento e fala da Kairya continuos
 * ao alternar entre Quartel-General e Campanhas. O Quartel-General permanece
 * montado e oculto quando Campanhas esta aberta; Campanhas desmonta ao sair.
 */
function App() {
  const [area, setArea] = useState<Area>('headquarters')
  const headquarters = useRef<HeadquartersHandle>(null)
  const campaigns = useRef<LanternTrailHandle>(null)
  const { stopVoice } = useAudio()
  const navigate = useCallback(
    (next: Area) => {
      stopVoice()
      // `flushSync`: o titulo da area aberta tem de estar no DOM (e visivel)
      // antes do foco. O foco no titulo e o que anuncia a troca de area ao
      // leitor de tela -- a URL e o documento nao mudam (decisao K5).
      flushSync(() => {
        setArea(next)
      })
      document.getElementById(HEADING_OF[next])?.focus()
    },
    [stopVoice],
  )
  const handleActionConfirmed = useCallback(() => {
    headquarters.current!.refresh()
    campaigns.current?.refresh()
  }, [])
  return (
    <div className="min-h-screen bg-bg-canvas text-text-primary lg:flex">
      <SideNav active={area} onNavigate={navigate} />
      <div className="headquarters-layout min-w-0 flex-1 lg:flex">
        <main className="area-main area-main--fab-clearance mx-auto w-full min-w-0 flex-1 px-4 pt-8 lg:px-6 lg:py-8 xl:p-8">
          <SoundInvite />
          <KairyaBubble />
          <Headquarters ref={headquarters} hidden={area !== 'headquarters'} />
          {area === 'campaigns' && (
            <Campaigns
              ref={campaigns}
              onOpenHeadquarters={() => {
                navigate('headquarters')
              }}
            />
          )}
        </main>
        <TutorPanel
          onActionConfirmed={handleActionConfirmed}
          boardHref={area === 'headquarters' ? '#missions-heading' : undefined}
          onGoToBoard={
            area !== 'headquarters'
              ? () => {
                  navigate('headquarters')
                }
              : undefined
          }
          campaignsHref={area === 'campaigns' ? `#${CAMPAIGNS_HEADING_ID}` : undefined}
          onGoToCampaigns={
            area !== 'campaigns'
              ? () => {
                  navigate('campaigns')
                }
              : undefined
          }
        />
      </div>
    </div>
  )
}

export default App
