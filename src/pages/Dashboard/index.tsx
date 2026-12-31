import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { format, differenceInDays, parseISO } from 'date-fns'
import { es } from 'date-fns/locale'
import { AEAT_MODELS } from '@data/aeat-models'
import { TGSS_TRAMITES } from '@data/tgss-tramites'
import { useCertPicker } from '@contexts/CertPickerContext'
import RenewalModal, { CertForRenewal } from '@pages/Certificates/RenewalModal'

interface UserShortcut {
  id: number
  name: string
  url: string
  certificate_id: number | null
  cert_alias: string | null
  client_name: string | null
  use_count: number
  color: string
  notes: string | null
}

interface UpcomingDeadline {
  id: number
  name: string
  model_number: string
  due_date: string
  category: string
}

interface ExpiringCert {
  id: number
  alias: string
  client_name: string
  client_nif: string
  issuer: string
  subject: string
  valid_to: string
}

interface QuickAccess {
  label: string
  sublabel: string
  color: string
  portalUrl: string
}

type UsageMap = Record<string, { count: number; lastUsed: string }>

const aeat = (model: string): QuickAccess | null => {
  const m = AEAT_MODELS.find((x) => x.model === model)
  if (!m) return null
  return { label: `Modelo ${m.model}`, sublabel: m.name, color: '#b0803a', portalUrl: m.portal_url }
}

const tgss = (id: string): QuickAccess | null => {
  const t = TGSS_TRAMITES.find((x) => x.id === id)
  if (!t) return null
  return { label: t.name, sublabel: t.system, color: '#3b7dd8', portalUrl: t.portal_url }
}

const QUICK_ACCESS: QuickAccess[] = [
  tgss('vida-laboral')!,
  tgss('jubilacion')!,
  tgss('idc-reta')!,
  tgss('alta-reta')!,
  tgss('baja-reta')!,
  tgss('cambio-base-reta')!,
  aeat('111')!,
  aeat('190')!,
  { label: 'DEHU', sublabel: 'Notificaciones electrónicas', color: '#17899f', portalUrl: 'https://dehu.redsara.es/' },
  { label: 'IMPORTASS', sublabel: 'Portal autónomos Seg. Social', color: '#2f9e74', portalUrl: 'https://portal.seg-social.gob.es/wps/portal/importass/importass' },
].filter(Boolean)

function greeting(): string {
  const hour = new Date().getHours()
  return hour < 6 ? 'Buenas noches' : hour < 14 ? 'Buenos días' : hour < 21 ? 'Buenas tardes' : 'Buenas noches'
}

export default function Dashboard() {
  const navigate = useNavigate()
  const { openCertPicker } = useCertPicker()
  const [deadlines, setDeadlines] = useState<UpcomingDeadline[]>([])
  const [expiringCerts, setExpiringCerts] = useState<ExpiringCert[]>([])
  const [stats, setStats] = useState({ clients: 0, certs: 0, notifications: 0 })
  const [usage, setUsage] = useState<UsageMap>({})
  const [urlOverrides, setUrlOverrides] = useState<Record<string, string>>({})
  const [editingLabel, setEditingLabel] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const [userShortcuts, setUserShortcuts] = useState<UserShortcut[]>([])
  const [launchingShortcut, setLaunchingShortcut] = useState<UserShortcut | null>(null)
  const launchingShortcutRef = useRef<UserShortcut | null>(null)
  const [shortcutPassword, setShortcutPassword] = useState('')
  const [shortcutError, setShortcutError] = useState('')
  const [shortcutLaunching, setShortcutLaunching] = useState(false)
  const [renewingCert, setRenewingCert] = useState<CertForRenewal | null>(null)

  useEffect(() => {
    Promise.all([
      window.api.settings.get('quick_access_usage'),
      window.api.settings.get('quick_access_url_overrides'),
      window.api.calendar.getUpcoming(30),
      window.api.clients.getAll(),
      window.api.certificates.getAll(),
      window.api.notifications.getAll(),
      window.api.shortcuts.getTop(6),
    ]).then(([usageVal, overridesVal, dl, clients, certs, notifs, topSc]) => {
      setUserShortcuts(topSc as UserShortcut[])
      if (usageVal) setUsage(JSON.parse(usageVal as string) as UsageMap)
      if (overridesVal) setUrlOverrides(JSON.parse(overridesVal as string) as Record<string, string>)
      setDeadlines((dl as UpcomingDeadline[]).slice(0, 8))
      const today = new Date()
      const expiring = (certs as ExpiringCert[]).filter((c) => {
        if (!c.valid_to) return false
        const days = differenceInDays(parseISO(c.valid_to), today)
        return days <= 90  // include expired and up to 90 days ahead
      }).sort((a, b) => differenceInDays(parseISO(a.valid_to), today) - differenceInDays(parseISO(b.valid_to), today))
      setExpiringCerts(expiring.slice(0, 8))
      setStats({
        clients: (clients as unknown[]).length,
        certs: (certs as unknown[]).length,
        notifications: (notifs as { status: string }[]).filter((n) => n.status === 'unread').length,
      })
    })
  }, [])

  const trackUsage = (url: string) => {
    setUsage((prev) => {
      const entry = prev[url] ?? { count: 0, lastUsed: '' }
      const next = { ...prev, [url]: { count: entry.count + 1, lastUsed: new Date().toISOString() } }
      window.api.settings.set('quick_access_usage', JSON.stringify(next))
      return next
    })
  }

  const saveUrlOverride = (label: string, url: string) => {
    setUrlOverrides((prev) => {
      const next = { ...prev, [label]: url }
      window.api.settings.set('quick_access_url_overrides', JSON.stringify(next))
      return next
    })
    setEditingLabel(null)
  }

  const resetUrlOverride = (label: string) => {
    setUrlOverrides((prev) => {
      const next = { ...prev }
      delete next[label]
      window.api.settings.set('quick_access_url_overrides', JSON.stringify(next))
      return next
    })
    setEditingLabel(null)
  }

  const sortedQuickAccess = [...QUICK_ACCESS].sort((a, b) => {
    const ua = usage[a.portalUrl]
    const ub = usage[b.portalUrl]
    if (!ua && !ub) return 0
    if (!ua) return 1
    if (!ub) return -1
    if (ub.count !== ua.count) return ub.count - ua.count
    return ub.lastUsed.localeCompare(ua.lastUsed)
  })

  const categoryColor: Record<string, string> = {
    irpf: '#3b7dd8', iva: '#8568c9', sociedades: '#c8692e',
    retenciones: '#2f9e74', informativas: '#c05a8b', ss: '#a87d0e',
    otros: 'var(--color-text-muted)',
  }

  const daysUntil = (date: string) => differenceInDays(parseISO(date), new Date())

  // Helper que actualiza tanto el ref (lectura síncrona) como el state (re-render)
  // para evitar stale closures en onKeyDown/onClick de la modal.
  const openShortcut = (sc: UserShortcut) => {
    launchingShortcutRef.current = sc
    setLaunchingShortcut(sc)
    setShortcutPassword('')
    setShortcutError('')
  }

  return (
    <div className="space-y-6">

      <h2 className="text-center pt-2 pb-1" style={{ fontSize: '32px', color: 'var(--color-text-primary)' }}>
        <span style={{ color: 'var(--color-accent)', marginRight: '0.6rem' }}>✳</span>
        {greeting()}
      </h2>

      {/* Mis accesos directos (usuario) */}
      {userShortcuts.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1">
            <div className="kicker">Mis accesos directos</div>
            <button className="btn-ghost" style={{ fontSize: '12px' }} onClick={() => navigate('/accesos-directos')}>
              Gestionar →
            </button>
          </div>
          <div className="divider-gold-thin mb-4" style={{ width: '40px' }} />
          <div className="grid grid-cols-6 gap-2">
            {userShortcuts.map((sc) => (
              <button
                key={sc.id}
                className="card p-0 text-left"
                style={{ borderTop: `2px solid ${sc.color}`, cursor: 'pointer', background: 'var(--color-bg-card)' }}
                onClick={() => {
                  if (sc.certificate_id) {
                    openShortcut(sc)
                  } else {
                    window.api.shortcuts.recordUse(sc.id)
                    window.api.app.openExternal(sc.url)
                  }
                }}
              >
                <div style={{ padding: '0.6rem 0.7rem' }}>
                  <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--color-text-primary)', lineHeight: 1.3 }}>
                    {sc.name}
                  </div>
                  {sc.cert_alias && (
                    <div style={{ fontSize: '12px', color: sc.color, marginTop: '2px', fontVariantNumeric: 'tabular-nums' }}>
                      ⚡ {sc.cert_alias}
                    </div>
                  )}
                  {sc.use_count > 0 && (
                    <div style={{ fontSize: '12px', color: 'var(--color-text-muted)', marginTop: '1px', fontVariantNumeric: 'tabular-nums' }}>
                      {sc.use_count} uso{sc.use_count !== 1 ? 's' : ''}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>

          {/* Inline mini password modal for shortcuts with cert */}
          {launchingShortcut && (
            <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: 'var(--color-backdrop)' }}>
              <div className="card w-full max-w-sm p-0">
                <div className="flex items-center justify-between px-5 py-4 border-b" style={{ borderColor: 'var(--color-border)', borderLeft: `3px solid ${launchingShortcut.color}` }}>
                  <div>
                    <div className="kicker mb-0.5">Acceso directo</div>
                    <h2 style={{ fontSize: '15px', fontWeight: 700, color: 'var(--color-text-primary)' }}>
                      {launchingShortcut.name}
                    </h2>
                    {launchingShortcut.cert_alias && (
                      <div style={{ fontSize: '13px', color: 'var(--color-text-muted)', marginTop: '2px' }}>
                        ⚡ <span style={{ color: 'var(--color-accent)' }}>{launchingShortcut.cert_alias}</span>
                        {launchingShortcut.client_name && <span> · {launchingShortcut.client_name}</span>}
                      </div>
                    )}
                  </div>
                  <button className="btn-ghost" onClick={() => setLaunchingShortcut(null)}>✕</button>
                </div>
                <div style={{ padding: '1.25rem' }}>
                  <label className="field-label">Contraseña maestra</label>
                  <input
                    className="field-input"
                    type="password"
                    value={shortcutPassword}
                    onChange={(e) => { setShortcutPassword(e.target.value); setShortcutError('') }}
                    placeholder="Contraseña maestra del despacho..."
                    autoFocus
                    onKeyDown={async (e) => {
                      if (e.key !== 'Enter' || shortcutLaunching || !shortcutPassword.trim()) return
                      const sc = launchingShortcutRef.current!
                      setShortcutLaunching(true)
                      try {
                        await window.api.certificates.openPortalWithCert({
                          certId: sc.certificate_id!,
                          url: sc.url,
                          masterPassword: shortcutPassword.trim(),
                        })
                        window.api.shortcuts.recordUse(sc.id)
                        setLaunchingShortcut(null)
                        launchingShortcutRef.current = null
                      } catch (err: unknown) {
                        setShortcutError(err instanceof Error ? err.message : String(err))
                      } finally {
                        setShortcutLaunching(false)
                      }
                    }}
                  />
                  {shortcutError && (
                    <p style={{ fontSize: '13px', color: 'var(--color-danger)', marginTop: '0.4rem', fontVariantNumeric: 'tabular-nums' }}>
                      {shortcutError}
                    </p>
                  )}
                  <div className="flex justify-end gap-2" style={{ marginTop: '1rem' }}>
                    <button className="btn-secondary" onClick={() => setLaunchingShortcut(null)}>Cancelar</button>
                    <button
                      className="btn-primary"
                      disabled={shortcutLaunching || !shortcutPassword.trim()}
                      onClick={async () => {
                        if (!shortcutPassword.trim()) return
                        const sc = launchingShortcutRef.current!
                        setShortcutLaunching(true)
                        try {
                          await window.api.certificates.openPortalWithCert({
                            certId: sc.certificate_id!,
                            url: sc.url,
                            masterPassword: shortcutPassword.trim(),
                          })
                          window.api.shortcuts.recordUse(sc.id)
                          setLaunchingShortcut(null)
                          launchingShortcutRef.current = null
                        } catch (err: unknown) {
                          setShortcutError(err instanceof Error ? err.message : String(err))
                        } finally {
                          setShortcutLaunching(false)
                        }
                      }}
                    >
                      {shortcutLaunching ? 'Abriendo...' : 'Abrir →'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Accesos rápidos (trámites integrados) */}
      <div>
        <div className="kicker mb-1">Accesos rápidos</div>
        <div className="divider-gold-thin mb-4" style={{ width: '40px' }} />
        <div className="grid grid-cols-4 gap-3">
          {sortedQuickAccess.map((q) => {
            const effectiveUrl = urlOverrides[q.label] ?? q.portalUrl
            const uses = usage[q.portalUrl]?.count ?? 0
            const isEditing = editingLabel === q.label
            const isOverridden = !!urlOverrides[q.label]

            return (
              <div key={q.label} className="card p-0" style={{ borderTop: `2px solid ${q.color}` }}>
                <div style={{ padding: '0.75rem 0.75rem 0.5rem' }}>
                  <div className="flex items-start justify-between gap-1">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--color-text-primary)', lineHeight: 1.3 }}>
                        {q.label}
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--color-text-muted)', lineHeight: 1.3 }}>
                        {q.sublabel}
                      </div>
                      {uses > 0 && (
                        <div style={{ fontSize: '12px', color: q.color, marginTop: '2px', fontVariantNumeric: 'tabular-nums' }}>
                          {uses} {uses === 1 ? 'uso' : 'usos'}
                        </div>
                      )}
                    </div>
                    <button
                      title="Editar URL"
                      style={{
                        fontSize: '12px', color: isOverridden ? q.color : 'var(--color-text-muted)',
                        background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px', flexShrink: 0,
                      }}
                      onClick={() => { setEditingLabel(q.label); setEditingValue(effectiveUrl) }}
                    >
                      ✎
                    </button>
                  </div>

                  {isEditing && (
                    <div style={{ marginTop: '0.5rem' }}>
                      <input
                        className="field-input"
                        value={editingValue}
                        onChange={(e) => setEditingValue(e.target.value)}
                        style={{ fontSize: '12px', fontVariantNumeric: 'tabular-nums', marginBottom: '0.35rem' }}
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') saveUrlOverride(q.label, editingValue)
                          if (e.key === 'Escape') setEditingLabel(null)
                        }}
                      />
                      <div className="flex gap-1">
                        <button className="btn-primary" style={{ fontSize: '12px', padding: '2px 6px' }}
                          onClick={() => saveUrlOverride(q.label, editingValue)}>
                          Guardar
                        </button>
                        {isOverridden && (
                          <button className="btn-ghost" style={{ fontSize: '12px', padding: '2px 6px', color: 'var(--color-danger)' }}
                            onClick={() => resetUrlOverride(q.label)}>
                            Restablecer
                          </button>
                        )}
                        <button className="btn-ghost" style={{ fontSize: '12px', padding: '2px 6px' }}
                          onClick={() => setEditingLabel(null)}>
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {!isEditing && (
                  <div className="flex gap-1" style={{ padding: '0 0.5rem 0.5rem' }}>
                    <button
                      className="btn-ghost"
                      style={{ fontSize: '12px', flex: 1, justifyContent: 'center' }}
                      onClick={() => { trackUsage(q.portalUrl); window.api.app.openExternal(effectiveUrl) }}
                    >
                      Sede →
                    </button>
                    <button
                      className="btn-ghost"
                      style={{ fontSize: '12px', flex: 1, justifyContent: 'center', color: 'var(--color-accent)' }}
                      onClick={() => { trackUsage(q.portalUrl); openCertPicker(q.label, effectiveUrl) }}
                    >
                      Con cert. →
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Clientes activos', value: stats.clients, path: '/clients' },
          { label: 'Certificados', value: stats.certs, path: '/certificates' },
          { label: 'Notificaciones nuevas', value: stats.notifications, path: '/notifications' },
        ].map((s) => (
          <div key={s.label} className="card card-accent p-5 interactive" onClick={() => navigate(s.path)}>
            <div className="kicker mb-3">{s.label}</div>
            <div className="font-serif font-bold text-4xl" style={{ color: 'var(--color-text-primary)', letterSpacing: '-0.02em' }}>
              {s.value}
            </div>
          </div>
        ))}
      </div>

      {/* Renovaciones pendientes */}
      {expiringCerts.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1">
            <div className="kicker" style={{ color: expiringCerts.some(c => differenceInDays(parseISO(c.valid_to), new Date()) < 0) ? 'var(--color-danger)' : undefined }}>
              {expiringCerts.some(c => differenceInDays(parseISO(c.valid_to), new Date()) < 0) ? '⚠ ' : ''}Renovaciones pendientes
            </div>
            <button className="btn-ghost" style={{ fontSize: '12px' }} onClick={() => navigate('/certificates')}>
              Ver todos →
            </button>
          </div>
          <div className="divider-gold-thin mb-4" style={{ width: '40px' }} />
          <div
            className="card p-0"
            style={{ overflow: 'hidden' }}
          >
            {expiringCerts.map((c) => {
              const days = daysUntil(c.valid_to)
              const expired = days < 0
              const urgent = !expired && days <= 30
              const color = expired ? 'var(--color-danger)' : urgent ? '#c8692e' : '#a87d0e'
              return (
                <div
                  key={c.id}
                  className="flex items-center justify-between px-5 py-3 border-b"
                  style={{ borderColor: 'var(--color-border)', borderLeft: `3px solid ${color}` }}
                >
                  <div>
                    <div style={{ fontSize: '14px', color: 'var(--color-text-primary)', fontWeight: 500 }}>{c.alias}</div>
                    <div style={{ fontSize: '13px', color: 'var(--color-text-muted)' }}>
                      {c.client_name || '—'}
                      {' · '}
                      {expired
                        ? `Caducó el ${format(parseISO(c.valid_to), "d MMM yyyy", { locale: es })}`
                        : `Caduca el ${format(parseISO(c.valid_to), "d MMM yyyy", { locale: es })}`}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`badge ${expired ? 'badge-critical' : urgent ? 'badge-warning' : 'badge-pending'}`}
                      style={{ fontSize: '12px' }}
                    >
                      {expired ? 'Caducado' : `${days}d`}
                    </span>
                    <button
                      className="btn-ghost"
                      style={{ fontSize: '13px', color, fontWeight: 600 }}
                      onClick={() => setRenewingCert({
                        id: c.id,
                        alias: c.alias,
                        issuer: c.issuer,
                        subject: c.subject,
                        valid_to: c.valid_to,
                        client_name: c.client_name,
                        client_nif: c.client_nif,
                      })}
                    >
                      {expired ? '⚠ Gestionar' : '↻ Renovar'}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div className="grid grid-cols-3 gap-6">
        {/* Plazos fiscales próximos */}
        <div className="card p-0 col-span-2">
          <div className="flex items-center justify-between px-5 py-4 border-b" style={{ borderColor: 'var(--color-border)' }}>
            <div>
              <div className="kicker">Próximos 30 días</div>
              <div className="font-serif font-bold text-lg mt-0.5" style={{ color: 'var(--color-text-primary)' }}>
                Calendario fiscal
              </div>
            </div>
            <button className="btn-ghost text-xs" onClick={() => navigate('/calendar')}>Ver todo →</button>
          </div>
          <div className="divide-y" style={{ borderColor: 'var(--color-border)' }}>
            {deadlines.length === 0 && (
              <div className="px-5 py-8 text-center" style={{ color: 'var(--color-text-muted)', fontSize: '14px' }}>
                No hay vencimientos en los próximos 30 días
              </div>
            )}
            {deadlines.map((d) => {
              const days = daysUntil(d.due_date)
              return (
                <div key={d.id} className="flex items-center justify-between px-5 py-3">
                  <div className="flex items-center gap-3">
                    <div className="w-1 h-8 flex-shrink-0" style={{ background: categoryColor[d.category] ?? 'var(--color-text-muted)' }} />
                    <div>
                      <div style={{ fontSize: '14px', color: 'var(--color-text-primary)', fontWeight: 500 }}>
                        {d.model_number && (
                          <span style={{ color: 'var(--color-accent)', fontVariantNumeric: 'tabular-nums', fontSize: '13px', marginRight: '0.5rem' }}>
                            M-{d.model_number}
                          </span>
                        )}
                        {d.name}
                      </div>
                      <div style={{ fontSize: '13px', color: 'var(--color-text-muted)' }}>
                        {format(parseISO(d.due_date), "d 'de' MMMM", { locale: es })}
                      </div>
                    </div>
                  </div>
                  <div>
                    {days <= 7 ? <span className="badge badge-critical">{days}d</span>
                      : days <= 15 ? <span className="badge badge-warning">{days}d</span>
                      : <span className="badge badge-pending">{days}d</span>}
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* Certificados próximos a caducar */}
        <div className="card p-0">
          <div className="px-4 py-3 border-b" style={{ borderColor: 'var(--color-border)' }}>
            <div className="kicker" style={{ fontSize: '12px' }}>
              {expiringCerts.some(c => daysUntil(c.valid_to) < 0) ? '⚠ Alerta' : 'Alerta'}
            </div>
            <div className="font-serif font-bold" style={{ color: 'var(--color-text-primary)', fontSize: '15px' }}>Certificados</div>
          </div>
          <div>
            {expiringCerts.length === 0 ? (
              <div className="px-4 py-4 text-center" style={{ color: 'var(--color-text-muted)', fontSize: '13px' }}>
                ✓ Sin alertas de caducidad
              </div>
            ) : (
              expiringCerts.slice(0, 5).map((c) => {
                const days = daysUntil(c.valid_to)
                const expired = days < 0
                const color = expired ? 'var(--color-danger)' : days <= 30 ? '#c8692e' : '#a87d0e'
                return (
                  <div
                    key={c.id}
                    className="flex items-center justify-between px-4 py-2.5 border-b"
                    style={{ borderColor: 'var(--color-border)', borderLeft: `2px solid ${color}` }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: '13px', color: 'var(--color-text-primary)', fontWeight: 500 }}>{c.alias}</div>
                      <div style={{ fontSize: '13px', color: 'var(--color-text-muted)' }}>{c.client_name}</div>
                    </div>
                    <div className="flex items-center gap-1.5" style={{ flexShrink: 0 }}>
                      <span className={`badge ${expired ? 'badge-critical' : days <= 30 ? 'badge-warning' : 'badge-pending'}`} style={{ fontSize: '12px' }}>
                        {expired ? 'Cad.' : `${days}d`}
                      </span>
                      <button
                        className="btn-ghost"
                        style={{ fontSize: '12px', color, fontWeight: 600, padding: '2px 4px' }}
                        onClick={() => setRenewingCert({
                          id: c.id,
                          alias: c.alias,
                          issuer: c.issuer,
                          subject: c.subject,
                          valid_to: c.valid_to,
                          client_name: c.client_name,
                          client_nif: c.client_nif,
                        })}
                      >
                        ↻
                      </button>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </div>

      {/* Renewal modal triggered from Dashboard */}
      {renewingCert && (
        <RenewalModal
          cert={renewingCert}
          onClose={() => setRenewingCert(null)}
          onImport={() => {
            setRenewingCert(null)
            navigate('/certificates')
          }}
        />
      )}
    </div>
  )
}
