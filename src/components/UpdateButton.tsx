import { useUpdate } from '@contexts/UpdateContext'

/** Aparece solo cuando hay una versión nueva publicada. */
export default function UpdateButton() {
  const { info, phase, percent, error, install } = useUpdate()
  if (!info?.available) return null

  if (phase === 'drag') {
    return (
      <div className="update-box">
        <p>Arrastra <strong>Aurea Certificados</strong> a Aplicaciones y elige «Reemplazar».</p>
        <button className="btn-primary w-full" onClick={() => window.api.app.quit()}>
          Cerrar ÁureaCert
        </button>
      </div>
    )
  }

  const busy = phase === 'downloading' || phase === 'installing'
  return (
    <div className="mb-2">
      <button className="btn-primary w-full" onClick={install} disabled={busy}>
        {phase === 'downloading' ? `Descargando… ${percent}%`
          : phase === 'installing' ? 'Instalando…'
          : `Actualizar a v${info.latest}`}
      </button>
      {error && <p className="update-error">{error}</p>}
    </div>
  )
}
