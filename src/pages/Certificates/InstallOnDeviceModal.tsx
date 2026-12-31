import { useState } from 'react'
import { errorMessage } from '@lib/errors'

interface Props {
  cert: { id: number; alias: string }
  onClose: () => void
}

export default function InstallOnDeviceModal({ cert, onClose }: Props) {
  const [password, setPassword] = useState('')
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const install = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!password.trim()) return
    setWorking(true)
    setError('')
    try {
      const { alreadyThere } = await window.api.certificates.installOnDevice({
        certId: cert.id,
        masterPassword: password.trim(),
      })
      setMessage(
        alreadyThere
          ? 'Este certificado ya está en tu equipo. No se ha cambiado nada.'
          : 'Instalado. Cierra el navegador y vuelve a abrirlo para que aparezca.'
      )
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="modal-backdrop">
      <form onSubmit={install} className="card modal w-full max-w-md p-6">
        <h2 className="font-serif text-lg mb-1">Instalar en el navegador</h2>
        <p className="hint mb-4">
          «{cert.alias}» se añadirá de forma permanente al almacén de este equipo (llavero en Mac, almacén personal en
          Windows) y podrás usarlo fuera de ÁureaCert.
        </p>
        {message ? (
          <p className="mb-4" style={{ fontSize: '14px', color: 'var(--color-success)' }}>{message}</p>
        ) : (
          <input
            className="field-input mb-3"
            type="password"
            placeholder="Contraseña maestra"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
          />
        )}
        {error && <p className="mb-3" style={{ fontSize: '14px', color: 'var(--color-danger)' }}>{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {message ? 'Cerrar' : 'Cancelar'}
          </button>
          {!message && (
            <button type="submit" className="btn-primary" disabled={working || !password.trim()}>
              {working ? 'Instalando…' : 'Instalar'}
            </button>
          )}
        </div>
      </form>
    </div>
  )
}
