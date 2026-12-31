import { useLocation } from 'react-router-dom'

const titles: Record<string, string> = {
  '/clients': 'Clientes',
  '/certificates': 'Certificados',
  '/accesos-directos': 'Accesos directos',
  '/notifications': 'Notificaciones',
  '/tramites/aeat': 'Trámites AEAT',
  '/tramites/tgss': 'Trámites Seguridad Social',
  '/tramites/justicia': 'Justicia · LexNET',
  '/calendar': 'Calendario',
  '/settings': 'Configuración',
}

interface TopbarProps {
  onLock: () => void
}

export default function Topbar({ onLock }: TopbarProps) {
  const { pathname } = useLocation()
  const date = new Date().toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })

  return (
    <header className="drag-region flex items-center justify-between px-8 pt-5 pb-3 flex-shrink-0">
      <h1 className="text-2xl" style={{ color: 'var(--color-text-primary)' }}>
        {titles[pathname] ?? ''}
      </h1>

      <div className="flex items-center gap-3">
        <span className="hint first-letter:uppercase">{date}</span>
        <button onClick={onLock} className="btn-ghost" title="Bloquear sesión">
          <svg width={15} height={15} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.6}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
          <span>Bloquear</span>
        </button>
      </div>
    </header>
  )
}
