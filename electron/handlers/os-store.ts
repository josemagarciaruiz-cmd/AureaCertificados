/**
 * Acceso al almacén de certificados del sistema (Windows / llavero de macOS).
 *
 * REGLA DE ORO: la aplicación solo puede borrar lo que ella misma ha añadido.
 * Un certificado que ya estaba en el equipo (el que el usuario usa en su navegador)
 * no se reinstala, no se modifica y no se borra jamás. Ante la duda, no se borra.
 *
 * Este módulo no depende de Electron ni de la base de datos para poder probarse
 * en Windows y macOS reales (ver scripts/test-os-store.mjs).
 */
import { execFile } from 'child_process'
import { homedir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

const run = promisify(execFile)

/** 'identity' = certificado con su clave privada; 'cert-only' = solo la parte pública. */
export type Presence = 'identity' | 'cert-only' | 'absent' | 'unknown'

export interface OsStoreAdapter {
  probe(sha1: string): Promise<Presence>
  /** `temporary` permite a las ventanas de la app usar la clave sin preguntar. */
  install(pfxPath: string, password: string, temporary: boolean): Promise<void>
  remove(sha1: string): Promise<void>
}

/** Registro persistente de lo que la app ha añadido (para limpiar tras un cierre brusco). */
export interface InstalledLedger {
  add(sha1: string): void
  delete(sha1: string): void
  all(): string[]
}

export interface Lease {
  /** true si el certificado se ha añadido en esta llamada. */
  installed: boolean
  release(): Promise<void>
}

function assertSha1(sha1: string): string {
  const clean = sha1.replace(/:/g, '').toUpperCase()
  if (!/^[0-9A-F]{40}$/.test(clean)) throw new Error('Huella de certificado no válida')
  return clean
}

export class CertBroker {
  /** Ventanas abiertas por cada certificado que ha añadido la app. */
  private inUse = new Map<string, number>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private os: OsStoreAdapter, private ledger: InstalledLedger) {}

  /** Serializa las operaciones: abrir varios portales a la vez no puede pisarse. */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** Deja el certificado disponible mientras se use y devuelve cómo soltarlo. */
  borrow(sha1Raw: string, pfxPath: string, password: string): Promise<Lease> {
    const sha1 = assertSha1(sha1Raw)
    return this.lock(async () => {
      const open = this.inUse.get(sha1)
      if (open !== undefined) {
        this.inUse.set(sha1, open + 1)
        return this.lease(sha1, false)
      }

      let presence = await this.os.probe(sha1)

      // Residuo de un cierre brusco: lo añadimos nosotros, así que seguimos siendo responsables.
      if (presence === 'identity' && this.ledger.all().includes(sha1)) {
        this.inUse.set(sha1, 1)
        return this.lease(sha1, false)
      }

      // Ya estaba en el equipo: se usa tal cual y no se vuelve a tocar.
      if (presence === 'identity') return { installed: false, release: async () => {} }

      // Solo es "nuestro" si sabemos con certeza que antes no había nada.
      const ours = presence === 'absent'
      if (ours) this.ledger.add(sha1) // antes de instalar, por si la app se cierra a mitad
      await this.os.install(pfxPath, password, true)

      if (!ours) return { installed: true, release: async () => {} }
      this.inUse.set(sha1, 1)
      return this.lease(sha1, true)
    })
  }

  private lease(sha1: string, installed: boolean): Lease {
    let released = false
    return {
      installed,
      release: () => {
        if (released) return Promise.resolve()
        released = true
        return this.lock(async () => {
          const open = this.inUse.get(sha1)
          if (open === undefined) return // pasó a ser permanente
          if (open > 1) {
            this.inUse.set(sha1, open - 1)
            return
          }
          this.inUse.delete(sha1)
          await this.removeOwn(sha1)
        })
      },
    }
  }

  private async removeOwn(sha1: string): Promise<boolean> {
    try {
      await this.os.remove(sha1)
      // Si no se ha podido quitar, se conserva la anotación para reintentarlo.
      if ((await this.os.probe(sha1)) === 'identity') return false
      this.ledger.delete(sha1)
      return true
    } catch {
      return false
    }
  }

  /** Quita los restos de sesiones anteriores. Nunca toca nada que no esté anotado. */
  cleanLeftovers(): Promise<{ cleaned: number }> {
    return this.lock(async () => {
      let cleaned = 0
      for (const sha1 of this.ledger.all()) {
        if (this.inUse.has(sha1)) continue
        if (await this.removeOwn(sha1)) cleaned++
      }
      return { cleaned }
    })
  }

  /** Instala de forma permanente, a petición del usuario. */
  installPermanently(sha1Raw: string, pfxPath: string, password: string): Promise<{ alreadyThere: boolean }> {
    const sha1 = assertSha1(sha1Raw)
    return this.lock(async () => {
      const borrowedByUs = this.inUse.has(sha1) || this.ledger.all().includes(sha1)
      const presence = await this.os.probe(sha1)
      if (presence === 'identity' && !borrowedByUs) return { alreadyThere: true }

      // Si lo teníamos prestado, se reinstala sin permisos temporales y deja de ser nuestro.
      if (presence === 'identity') await this.os.remove(sha1)
      await this.os.install(pfxPath, password, false)
      if ((await this.os.probe(sha1)) === 'absent') {
        throw new Error('El sistema no ha aceptado el certificado')
      }
      this.inUse.delete(sha1)
      this.ledger.delete(sha1)
      return { alreadyThere: false }
    })
  }
}

// ── Windows ──────────────────────────────────────────────────────────────────

/** -EncodedCommand evita todos los problemas de comillas de cmd.exe. */
async function powershell(script: string): Promise<string> {
  const encoded = Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${script}`, 'utf16le').toString('base64')
  // Si el proceso padre es PowerShell 7, la PSModulePath heredada impide a Windows
  // PowerShell cargar sus módulos de certificados. Sin ella usa la suya por defecto.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'))
  const { stdout } = await run('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    timeout: 30000,
    env,
  })
  return stdout.toString()
}

const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`

export function windowsAdapter(): OsStoreAdapter {
  return {
    async probe(sha1) {
      try {
        const out = await powershell(`
$ErrorActionPreference = 'Stop'
$found = 'absent'
foreach ($store in 'Cert:\\CurrentUser\\My', 'Cert:\\LocalMachine\\My') {
  $c = Get-ChildItem -Path $store | Where-Object { $_.Thumbprint -eq '${assertSha1(sha1)}' } | Select-Object -First 1
  if ($c) {
    if ($c.HasPrivateKey) { $found = 'identity'; break }
    $found = 'cert-only'
  }
}
Write-Output "AUREA:$found"`)
        const found = out.match(/AUREA:(identity|cert-only|absent)/)?.[1]
        return (found as Presence | undefined) ?? 'unknown'
      } catch (err) {
        console.warn('No se pudo consultar el almacén de certificados:', (err as Error).message.slice(-600))
        return 'unknown'
      }
    },
    async install(pfxPath, password) {
      await powershell(`
$ErrorActionPreference = 'Stop'
$pwdSecure = ConvertTo-SecureString -String ${psQuote(password)} -Force -AsPlainText
Import-PfxCertificate -FilePath ${psQuote(pfxPath)} -CertStoreLocation Cert:\\CurrentUser\\My -Password $pwdSecure -Exportable | Out-Null`)
    },
    async remove(sha1) {
      await powershell(
        `Remove-Item -Path 'Cert:\\CurrentUser\\My\\${assertSha1(sha1)}' -DeleteKey -ErrorAction SilentlyContinue`
      )
    },
  }
}

// ── macOS ────────────────────────────────────────────────────────────────────

/** `keychain` solo se cambia en las pruebas; en la app es el llavero de inicio de sesión. */
export function macAdapter(keychain = join(homedir(), 'Library/Keychains/login.keychain-db')): OsStoreAdapter {
  const security = async (args: string[]): Promise<string> => {
    const { stdout } = await run('security', args, { timeout: 30000, maxBuffer: 64 * 1024 * 1024 })
    return stdout.toString()
  }

  return {
    async probe(sha1) {
      const id = assertSha1(sha1)
      try {
        // Sin argumento busca en todos los llaveros del usuario; además se mira el de destino.
        const identities = (await security(['find-identity'])) + (await security(['find-identity', keychain]))
        if (identities.toUpperCase().includes(id)) return 'identity'
        const certs =
          (await security(['find-certificate', '-a', '-Z'])) +
          (await security(['find-certificate', '-a', '-Z', keychain]))
        return certs.toUpperCase().includes(id) ? 'cert-only' : 'absent'
      } catch {
        return 'unknown'
      }
    },
    async install(pfxPath, password, temporary) {
      const access = temporary ? ['-A'] : []
      await security(['import', pfxPath, '-k', keychain, '-f', 'pkcs12', '-P', password, ...access])
    },
    async remove(sha1) {
      const id = assertSha1(sha1)
      try {
        await security(['delete-identity', '-Z', id, keychain])
      } catch {
        await security(['delete-certificate', '-Z', id, keychain])
      }
    },
  }
}

/** Plataformas sin integración (Linux): no se instala ni se borra nada. */
export function noopAdapter(): OsStoreAdapter {
  return { probe: async () => 'unknown', install: async () => {}, remove: async () => {} }
}

export function platformAdapter(): OsStoreAdapter {
  if (process.platform === 'win32') return windowsAdapter()
  if (process.platform === 'darwin') return macAdapter()
  return noopAdapter()
}
