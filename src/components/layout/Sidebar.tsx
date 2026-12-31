import { useEffect, useState } from 'react'
import { NavLink } from 'react-router-dom'
import { useCertPicker } from '@contexts/CertPickerContext'
import { useUpdate } from '@contexts/UpdateContext'
import UpdateButton from '@components/UpdateButton'

const nav = [
  {
    group: 'Principal',
    items: [
      { path: '/inicio', label: 'Inicio', icon: IconDashboard },
      { path: '/clients', label: 'Clientes', icon: IconClients },
      { path: '/certificates', label: 'Certificados', icon: IconCert },
      { path: '/accesos-directos', label: 'Accesos directos', icon: IconShortcuts },
      { path: '/notifications', label: 'Notificaciones', icon: IconBell },
    ],
  },
  {
    group: 'Trámites',
    items: [
      { path: '/tramites/aeat', label: 'AEAT', icon: IconAEAT },
      { path: '/tramites/tgss', label: 'TGSS', icon: IconTGSS },
      { path: '/tramites/justicia', label: 'Justicia · LexNET', icon: IconJusticia },
    ],
  },
  {
    group: 'Gestión',
    items: [
      { path: '/calendar', label: 'Calendario Fiscal', icon: IconCalendar },
      { path: '/settings', label: 'Configuración', icon: IconSettings },
    ],
  },
]

export default function Sidebar() {
  const { openCertPicker } = useCertPicker()
  const { info } = useUpdate()
  // Versión real de la app: Electron la lee de package.json en desarrollo y de los
  // metadatos del paquete instalado en producción, así que se actualiza sola en cada
  // release sin tener que tocar este archivo.
  const [version, setVersion] = useState('')

  useEffect(() => {
    window.api.app.getVersion()
      .then(setVersion)
      .catch(() => setVersion(''))
  }, [])

  const isMac = navigator.userAgent.includes('Macintosh')

  return (
    <aside className="sidebar w-60 flex-shrink-0 flex flex-col">
      {/* Marca: en macOS deja hueco a los botones de la ventana */}
      <div className={`drag-region px-5 pb-4 ${isMac ? 'pt-11' : 'pt-5'}`}>
        <div className="font-serif text-xl" style={{ color: 'var(--color-text-primary)' }}>
          Áurea<span style={{ color: 'var(--color-accent)' }}>Cert</span>
        </div>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 pb-3">
        {nav.map((group) => (
          <div key={group.group} className="mb-4">
            <div className="nav-group">{group.group}</div>
            {group.items.map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
              >
                <item.icon size={17} />
                <span>{item.label}</span>
              </NavLink>
            ))}
            {group.group === 'Trámites' && (
              <button
                className="nav-item w-full text-left"
                onClick={() => openCertPicker('DEHU — Notificaciones electrónicas', 'https://dehu.redsara.es/')}
              >
                <IconDEHU size={17} />
                <span>DEHU</span>
                <span style={{ marginLeft: 'auto', color: 'var(--color-text-muted)' }}>↗</span>
              </button>
            )}
          </div>
        ))}
      </nav>

      {/* Versión instalada y actualización */}
      <div className="px-3 py-3" style={{ borderTop: '1px solid var(--color-border)' }}>
        <UpdateButton />
        <div className="hint px-2" title={version ? `Versión instalada: ${version}` : 'Leyendo versión...'}>
          Versión {version || '—'}{info && !info.available ? ' · al día' : ''}
        </div>
      </div>
    </aside>
  )
}

function IconDashboard({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
    </svg>
  )
}

function IconClients({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  )
}

function IconCert({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
    </svg>
  )
}

function IconBell({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
    </svg>
  )
}

function IconAEAT({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 14l6-6m-5.5.5h.01m4.99 5h.01M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16l3.5-2 3.5 2 3.5-2 3.5 2z" />
    </svg>
  )
}

function IconTGSS({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
    </svg>
  )
}

function IconJusticia({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v18m-7-3h14M6 7l-3 6h6l-3-6zm12 0l-3 6h6l-3-6zM5 7h14" />
    </svg>
  )
}

function IconCalendar({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
    </svg>
  )
}

function IconShortcuts({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
    </svg>
  )
}

function IconDEHU({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
    </svg>
  )
}

function IconSettings({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
      <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    </svg>
  )
}
