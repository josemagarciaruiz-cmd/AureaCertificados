import { useState } from 'react'
import { useUpdate } from '@contexts/UpdateContext'
import { getTheme, setTheme, type ThemeChoice } from '@lib/theme'

const OPTIONS: [ThemeChoice, string][] = [['system', 'Como el sistema'], ['light', 'Claro'], ['dark', 'Oscuro']]

export default function AppearanceCard() {
  const [theme, setChoice] = useState(getTheme)
  const { info, phase, error, check } = useUpdate()

  return (
    <div className="card p-5 mb-5 max-w-2xl flex flex-wrap items-center justify-between gap-4">
      <div>
        <div className="field-label">Apariencia</div>
        <div className="flex gap-1">
          {OPTIONS.map(([value, label]) => (
            <button
              key={value}
              className={theme === value ? 'btn-primary' : 'btn-secondary'}
              onClick={() => { setTheme(value); setChoice(value) }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div>
        <div className="field-label">Versión {info?.current ?? ''}</div>
        <button className="btn-secondary" onClick={check} disabled={phase !== 'idle'}>
          {phase === 'checking' ? 'Buscando…' : 'Buscar actualizaciones'}
        </button>
        <p className="hint mt-1">
          {error || (info ? (info.available ? `Disponible la v${info.latest}: botón abajo a la izquierda.` : 'Tienes la última versión.') : '')}
        </p>
      </div>
    </div>
  )
}
