import { app, ipcMain, BrowserWindow, session, dialog, shell } from 'electron'
import { getDb } from './database'
import { CertBroker, platformAdapter, type Lease } from './os-store'
import * as forge from 'node-forge'
import * as crypto from 'crypto'
import { readFileSync, writeFileSync, unlinkSync, appendFileSync } from 'fs'
import { tmpdir, homedir } from 'os'
import { join } from 'path'
import { exec } from 'child_process'
import { promisify } from 'util'
const execAsync = promisify(exec)

const ALGORITHM = 'aes-256-gcm'

/**
 * Computes the SHA-1 thumbprint of a certificate from its DER data.
 * Handles all formats Electron may provide in Certificate.data:
 *   – PEM string (-----BEGIN CERTIFICATE-----)
 *   – Raw binary string (Latin-1 encoded DER bytes)
 *   – Buffer / Uint8Array (some Electron versions)
 * Returns uppercase hex without colons, matching PowerShell Thumbprint format.
 */
function getCertSha1(certData: unknown): string {
  try {
    let derBuffer: Buffer
    if (Buffer.isBuffer(certData)) {
      derBuffer = certData
    } else if (certData instanceof Uint8Array) {
      derBuffer = Buffer.from(certData)
    } else if (typeof certData === 'string') {
      const match = certData.match(/-----BEGIN CERTIFICATE-----\s*([\s\S]+?)\s*-----END CERTIFICATE-----/)
      if (match) {
        derBuffer = Buffer.from(match[1].replace(/\s+/g, ''), 'base64')
      } else {
        derBuffer = Buffer.from(certData, 'binary')
      }
    } else {
      return ''
    }
    return crypto.createHash('sha1').update(derBuffer).digest('hex').toUpperCase()
  } catch {
    return ''
  }
}

/**
 * DER of the end-entity certificate: the one whose public key matches the private
 * key. A P12 may carry the issuing CA chain too, in any order.
 */
function getLeafDer(p12Buffer: Buffer, password: string): Buffer {
  const p12Der = forge.util.createBuffer(p12Buffer.toString('binary'))
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(p12Der), password)
  const keyBag =
    p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0] ??
    p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0]
  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [])
    .map((b) => b.cert)
    .filter((c): c is forge.pki.Certificate => !!c)
  const modulus = (keyBag?.key as forge.pki.rsa.PrivateKey | undefined)?.n
  const leaf = (modulus && certs.find((c) => (c.publicKey as forge.pki.rsa.PublicKey).n.equals(modulus))) || certs[0]
  if (!leaf) throw new Error('El archivo no contiene un certificado compatible')
  return Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(leaf)).getBytes(), 'binary')
}

function deriveKey(password: string, salt: Buffer): Buffer {
  return crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256')
}

function encryptP12(p12Buffer: Buffer, password: string): { encrypted: string; iv: string; salt: string } {
  const salt = crypto.randomBytes(16)
  const key = deriveKey(password, salt)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(p12Buffer), cipher.final()])
  const authTag = cipher.getAuthTag()
  const combined = Buffer.concat([authTag, encrypted])
  return {
    encrypted: combined.toString('base64'),
    iv: iv.toString('base64'),
    salt: salt.toString('base64'),
  }
}

function decryptP12(encryptedBase64: string, ivBase64: string, saltBase64: string, password: string): Buffer {
  const salt = Buffer.from(saltBase64, 'base64')
  const key = deriveKey(password, salt)
  const iv = Buffer.from(ivBase64, 'base64')
  const combined = Buffer.from(encryptedBase64, 'base64')
  const authTag = combined.subarray(0, 16)
  const encrypted = combined.subarray(16)
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()])
}

function parseP12Info(p12Buffer: Buffer, password: string): Record<string, string> {
  try {
    const p12Der = forge.util.createBuffer(p12Buffer.toString('binary'))
    const p12Asn1 = forge.asn1.fromDer(p12Der)
    const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, password)

    let subject = ''
    let issuer = ''
    let serialNumber = ''
    let validFrom = ''
    let validTo = ''
    let fingerprint = ''

    const bags = p12.getBags({ bagType: forge.pki.oids.certBag })
    const certBags = bags[forge.pki.oids.certBag]
    if (certBags && certBags.length > 0) {
      const cert = certBags[0].cert!
      const subjectAttrs = cert.subject.attributes
      const commonName = subjectAttrs.find((a) => a.name === 'commonName')
      subject = String(commonName?.value || subjectAttrs.map((a) => `${a.shortName}=${a.value}`).join(', '))
      issuer = cert.issuer.attributes.map((a) => `${a.shortName}=${a.value}`).join(', ')
      serialNumber = cert.serialNumber
      validFrom = cert.validity.notBefore.toISOString()
      validTo = cert.validity.notAfter.toISOString()
      const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes()
      const md = forge.md.sha1.create()
      md.update(der)
      fingerprint = md.digest().toHex().toUpperCase().match(/.{2}/g)!.join(':')
    }

    return { subject, issuer, serialNumber, validFrom, validTo, fingerprint }
  } catch {
    return { subject: '', issuer: '', serialNumber: '', validFrom: '', validTo: '', fingerprint: '' }
  }
}

function repackageP12(buffer: Buffer, originalPassword: string, newPassword: string): Buffer {
  const p12Der = forge.util.createBuffer(buffer.toString('binary'))
  const p12Asn1 = forge.asn1.fromDer(p12Der)
  const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, originalPassword)

  const keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })
  const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })
  const keyBag = keyBags[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0]
  const certs = (certBags[forge.pki.oids.certBag] ?? [])
    .map((b) => b.cert)
    .filter((c): c is forge.pki.Certificate => !!c)

  if (!keyBag?.key) throw new Error('No se encontró la clave privada en el P12')

  const newP12Asn1 = forge.pkcs12.toPkcs12Asn1(keyBag.key, certs, newPassword, {
    algorithm: '3des',
    friendlyName: certs[0]?.subject.getField('CN')?.value ?? undefined,
  })
  return Buffer.from(forge.asn1.toDer(newP12Asn1).getBytes(), 'binary')
}

/** Registro de lo que la app ha añadido al almacén del sistema. */
const ledger = {
  add: (sha1: string) => {
    getDb().prepare('INSERT OR REPLACE INTO app_installed_certs (thumbprint) VALUES (?)').run(sha1)
  },
  delete: (sha1: string) => {
    getDb().prepare('DELETE FROM app_installed_certs WHERE thumbprint = ?').run(sha1)
  },
  all: () =>
    (getDb().prepare('SELECT thumbprint FROM app_installed_certs').all() as { thumbprint: string }[])
      .map((r) => r.thumbprint),
}

const broker = new CertBroker(platformAdapter(), ledger)

/**
 * Quita del almacén del sistema los certificados temporales que hayan quedado de
 * una sesión anterior. Solo los que la propia app añadió: los que el usuario ya
 * tenía en su navegador no se tocan nunca.
 */
export function cleanOsStore(): Promise<{ cleaned: number }> {
  return broker.cleanLeftovers()
}

/** Escribe el certificado, con una contraseña de un solo uso, para que el sistema lo importe. */
async function withTempPfx<T>(
  p12Buffer: Buffer,
  masterPassword: string,
  fn: (pfxPath: string, pfxPassword: string) => Promise<T>
): Promise<T> {
  const pfxPassword = crypto.randomBytes(16).toString('hex')
  let pfx: Buffer
  try {
    pfx = repackageP12(p12Buffer, masterPassword, pfxPassword)
  } catch {
    throw new Error('No se pudo leer el certificado. Si fue importado antes de la última actualización, reimporta el archivo .p12.')
  }
  const pfxPath = join(tmpdir(), `aurea-${crypto.randomBytes(8).toString('hex')}.pfx`)
  writeFileSync(pfxPath, pfx, { mode: 0o600 })
  try {
    return await fn(pfxPath, pfxPassword)
  } finally {
    try { unlinkSync(pfxPath) } catch { /* ignore */ }
  }
}

export function registerCertificateHandlers(): void {
  ipcMain.handle('certificates:parseP12', (_, filePath: string, password: string) => {
    const buffer = readFileSync(filePath)
    return parseP12Info(buffer, password)
  })

  ipcMain.handle('certificates:getAll', () => {
    return getDb().prepare(`
      SELECT cert.*, c.name as client_name, c.nif_cif as client_nif
      FROM certificates cert
      LEFT JOIN clients c ON c.id = cert.client_id
      ORDER BY cert.alias ASC
    `).all()
  })

  // Lean endpoint: only metadata columns (no encrypted_p12/iv/salt blobs).
  // Use this wherever only alias + validity info is needed (e.g. dropdowns).
  ipcMain.handle('certificates:getAllMeta', () => {
    return getDb().prepare(`
      SELECT cert.id, cert.client_id, cert.alias, cert.valid_from, cert.valid_to,
             cert.issuer, cert.subject,
             c.name as client_name, c.nif_cif as client_nif
      FROM certificates cert
      LEFT JOIN clients c ON c.id = cert.client_id
      ORDER BY cert.alias ASC
    `).all()
  })

  ipcMain.handle('certificates:getByClient', (_, clientId: number) => {
    return getDb().prepare(`
      SELECT * FROM certificates WHERE client_id = ? ORDER BY alias ASC
    `).all(clientId)
  })

  ipcMain.handle('certificates:import', (_, data: {
    filePath: string
    password: string
    alias: string
    clientId: number | null
    masterPassword: string
  }) => {
    const buffer = readFileSync(data.filePath)
    const info = parseP12Info(buffer, data.password)

    // Use CN from the certificate as alias if the filename-derived alias is generic
    const resolvedAlias = data.alias || info.subject || 'Certificado'

    // Re-package so the inner P12 password equals masterPassword — required for OS store install later
    const repackaged = repackageP12(buffer, data.password, data.masterPassword)
    const { encrypted, iv, salt } = encryptP12(repackaged, data.masterPassword)

    const clientId = data.clientId ?? null

    const result = getDb().prepare(`
      INSERT INTO certificates
        (client_id, alias, issuer, serial_number, subject, valid_from, valid_to,
         encrypted_p12, iv, salt, fingerprint, source)
      VALUES
        (@clientId, @alias, @issuer, @serialNumber, @subject, @validFrom, @validTo,
         @encrypted, @iv, @salt, @fingerprint, 'manual')
    `).run({
      clientId,
      alias: resolvedAlias,
      issuer: info.issuer,
      serialNumber: info.serialNumber,
      subject: info.subject,
      validFrom: info.validFrom,
      validTo: info.validTo,
      encrypted,
      iv,
      salt,
      fingerprint: info.fingerprint,
    })

    const cert = getDb().prepare('SELECT * FROM certificates WHERE id = ?').get(result.lastInsertRowid)

    getDb().prepare(`
      INSERT INTO audit_log (certificate_id, certificate_alias, client_name, action)
      VALUES (?, ?, (SELECT name FROM clients WHERE id = ?), 'import')
    `).run(result.lastInsertRowid, resolvedAlias, clientId)

    return cert
  })

  ipcMain.handle('certificates:delete', (_, id: number) => {
    const cert = getDb().prepare('SELECT * FROM certificates WHERE id = ?').get(id) as Record<string, string> | undefined
    if (cert) {
      getDb().prepare(`
        INSERT INTO audit_log (certificate_id, certificate_alias, action)
        VALUES (?, ?, 'delete')
      `).run(id, cert.alias)
    }
    getDb().prepare('DELETE FROM certificates WHERE id = ?').run(id)
    return { success: true }
  })

  ipcMain.handle('certificates:getAuditLog', (_, certId?: number) => {
    if (certId) {
      return getDb().prepare(`
        SELECT * FROM audit_log WHERE certificate_id = ? ORDER BY timestamp DESC LIMIT 200
      `).all(certId)
    }
    return getDb().prepare(`
      SELECT * FROM audit_log ORDER BY timestamp DESC LIMIT 500
    `).all()
  })

  ipcMain.handle('certificates:openPortal', (_, certId: number, url: string) => {
    const cert = getDb().prepare('SELECT * FROM certificates WHERE id = ?').get(certId) as Record<string, string> | undefined
    if (!cert) return { success: false, error: 'Certificado no encontrado' }

    getDb().prepare(`
      INSERT INTO audit_log (certificate_id, certificate_alias, client_name, action, url)
      VALUES (?, ?, (SELECT name FROM clients WHERE id = ?), 'portal_access', ?)
    `).run(certId, cert.alias, cert.client_id, url)

    const win = BrowserWindow.getFocusedWindow()
    if (win) win.webContents.executeJavaScript(`window.open('${url}', '_blank')`)

    return { success: true }
  })

  ipcMain.handle('certificates:openPortalWithCert', async (_, data: {
    certId: number
    url: string
    masterPassword: string
  }) => {
    const dbCert = getDb().prepare(`
      SELECT cert.*, c.name as client_name FROM certificates cert
      LEFT JOIN clients c ON c.id = cert.client_id
      WHERE cert.id = ?
    `).get(data.certId) as Record<string, string> | undefined

    if (!dbCert) throw new Error('Certificado no encontrado')

    // Decrypt stored P12 (inner password = masterPassword for re-packaged certs)
    let p12Buffer: Buffer
    try {
      p12Buffer = decryptP12(dbCert.encrypted_p12, dbCert.iv, dbCert.salt, data.masterPassword)
    } catch {
      throw new Error('Contraseña maestra incorrecta')
    }
    const leafDer = getLeafDer(p12Buffer, data.masterPassword)
    const leafSha1 = crypto.createHash('sha1').update(leafDer).digest('hex').toUpperCase()
    // Electron format ("sha256/<base64>"): primary criterion in select-client-certificate
    const targetFingerprint = `sha256/${crypto.createHash('sha256').update(leafDer).digest('base64')}`

    // Si el certificado ya está en el equipo se usa tal cual; si no, se presta
    // mientras la ventana esté abierta. Nunca se borra nada que no hayamos puesto.
    const lease: Lease = await withTempPfx(p12Buffer, data.masterPassword, (pfxPath, pfxPassword) =>
      broker.borrow(leafSha1, pfxPath, pfxPassword)
    )

    // Non-blocking cleanup: closing the window never freezes the UI
    const cleanup = () => {
      lease.release().catch(() => { /* se reintenta en el siguiente arranque */ })
    }

    try {
      // Give Chromium time to pick up the updated OS cert store.
      if (lease.installed) await new Promise<void>((r) => setTimeout(r, 1200))

      // 4. Open browser window with an isolated session.
      //    CRITICAL FIX: intercept select-client-certificate at the APP level, scoped to
      //    this portal's session. The event is emitted by `app` (for EVERY webContents)
      //    and by individual webContents — but NOT by Session. Spanish gov portals (TGSS,
      //    Cl@ve, FNMT) frequently perform the certificate-authenticated request inside a
      //    POPUP or after a cross-origin redirect — a separate webContents that would not
      //    inherit a per-webContents listener, so Chromium fell back to auto-selecting the
      //    FIRST cert in the OS store. An app-level listener, filtered by session, governs
      //    the main window AND every popup/subframe that shares this partition.
      const partition = `cert-${data.certId}-${Date.now()}`
      const portalSession = session.fromPartition(partition)

      // ── Diagnostic helper ──────────────────────────────────────────────────────
      const pdfLogPath = join(app.getPath('userData'), 'pdf_debug.log')
      const pdfLog = (msg: string) => {
        try { appendFileSync(pdfLogPath, `[${new Date().toISOString()}] ${msg}\n`) } catch { /* non-blocking */ }
      }
      pdfLog(`=== PORTAL OPEN cert=${data.certId} url=${data.url} ===`)

      // PDF fix (Electron 29): plugins:true is deprecated and a no-op in modern Electron.
      // The real cause of blank PDF pages in TGSS is:
      //   1. X-Frame-Options: SAMEORIGIN/DENY — prevents the PDF from loading inside an iframe
      //   2. Content-Disposition: attachment — forces a download instead of inline rendering
      // This handler strips both obstacles so Chromium's built-in PDFium viewer activates.
      portalSession.webRequest.onHeadersReceived((details, callback) => {
        const headers = { ...details.responseHeaders }

        const ctKey = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type')
        const cdKey = Object.keys(headers).find((k) => k.toLowerCase() === 'content-disposition')
        const xfoKey = Object.keys(headers).find((k) => k.toLowerCase() === 'x-frame-options')
        const ct = ctKey ? (headers[ctKey] as string[]).join('') : ''
        // Es PDF si: el Content-Type dice "application/pdf" O la URL contiene patrones conocidos
        const isPdfCt = ct.toLowerCase().includes('application/pdf')
        const isPdfUrl = details.url.toLowerCase().includes('imprpdf') ||
                         details.url.toLowerCase().includes('insenacoder') ||
                         details.url.toLowerCase().includes('viewdoc') ||
                         details.url.toLowerCase().includes('generapdf') ||
                         details.url.toLowerCase().includes('.pdf')
        const isPdf = isPdfCt || isPdfUrl

        // Para cualquier PDF: volcar TODAS las cabeceras
        if (isPdf) {
          pdfLog(`=== PDF ENDPOINT ${details.statusCode} ${details.url} ===`)
          for (const [k, v] of Object.entries(headers)) {
            pdfLog(`  ${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
          }
        }

        // PDFium de Electron 29 NO renderiza PDFs en <iframe> con sandbox:true.
        // Solución: forzar attachment para que will-download lo capture y abra con el visor del SO.
        if (isPdf) {
          // Preservar el nombre de fichero original si el servidor lo envía
          let filename = 'documento.pdf'
          if (cdKey) {
            const cdVal = (headers[cdKey] as string[]).join('')
            const fnMatch = cdVal.match(/filename[^;=\n]*=(["']?)([^"'\n;]+)\1/i)
            if (fnMatch?.[2]) {
              filename = decodeURIComponent(fnMatch[2].replace(/\+/g, ' ').trim()) || 'documento.pdf'
            }
          }
          pdfLog(`  → Forcing attachment: filename="${filename}" isPdfCt=${isPdfCt} isPdfUrl=${isPdfUrl}`)
          // CRÍTICO: borrar las claves originales (ej. "Content-type", "Content-disposition")
          // antes de establecer las nuevas en minúsculas. Sin este paso, Chromium recibe
          // AMBAS cabeceras (ej. "Content-disposition: inline" + "content-disposition: attachment")
          // y usa la primera, ignorando nuestra corrección → página en blanco (bug SEPE).
          if (ctKey) delete headers[ctKey]
          if (cdKey) delete headers[cdKey]
          if (xfoKey) delete headers[xfoKey]
          const cspKey2 = Object.keys(headers).find((k) => k.toLowerCase() === 'content-security-policy')
          if (cspKey2) delete headers[cspKey2]
          headers['content-type'] = ['application/pdf']
          headers['content-disposition'] = [`attachment; filename="${filename}"`]
          pdfLog(`  → callback(attachment) enviado`)
          callback({ responseHeaders: headers })
          return
        }

        // Para el resto de respuestas: solo eliminar X-Frame-Options
        if (xfoKey) {
          pdfLog(`  → Removing X-Frame-Options`)
          delete headers[xfoKey]
        }

        callback({ responseHeaders: headers })
      })

      // ── Auto-open PDF downloads desde el portal ────────────────────────────────────
      // Cuando ImprPDF/InSeNaCoder devuelve el PDF con Content-Disposition:attachment,
      // Electron dispara will-download. Lo guardamos en temp y abrimos con el visor del SO.
      // Directorio persistente para resoluciones descargadas (no Temp, que se autolimpia)
      const resolDir = join(app.getPath('userData'), 'resoluciones')
      try { require('fs').mkdirSync(resolDir, { recursive: true }) } catch { /* ya existe */ }

      portalSession.on('will-download', (_event, item) => {
        const url = item.getURL()
        const mime = item.getMimeType()
        if (url.includes('ImprPDF') || url.includes('InSeNaCoder') || mime === 'application/pdf') {
          const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const savePath = join(resolDir, `resolucion-${ts}.pdf`)
          pdfLog(`WILL-DOWNLOAD PDF url=${url} mime=${mime} → saving to ${savePath}`)
          item.setSavePath(savePath)
          item.once('done', (_ev, state) => {
            if (state === 'completed') {
              const exists = require('fs').existsSync(savePath)
              pdfLog(`PDF done: state=completed exists=${exists} path=${savePath}`)
              if (exists) {
                shell.openPath(savePath).then((errMsg) => {
                  if (errMsg) pdfLog(`shell.openPath FAILED: "${errMsg}"`)
                  else pdfLog(`shell.openPath OK`)
                })
              } else {
                pdfLog(`PDF file NOT FOUND after save — skipping open`)
              }
            } else {
              pdfLog(`PDF download failed: state=${state}`)
            }
          })
        }
      })

      const selectCertHandler = (
        event: Electron.Event,
        eventWebContents: Electron.WebContents,
        _url: string,
        list: Electron.Certificate[],
        callback: (certificate?: Electron.Certificate) => void
      ): void => {
        // Only handle requests from THIS portal's session; let every other window
        // (including the main app window) keep Chromium's default behaviour.
        if (eventWebContents.session !== portalSession) return

        event.preventDefault()

        // ── Diagnostic log ──
        try {
          appendFileSync(
            join(app.getPath('userData'), 'cert_debug.log'),
            `[${new Date().toISOString()}] SELECT-CLIENT-CERTIFICATE\n` +
            `  url           : ${_url}\n` +
            `  targetFP      : ${targetFingerprint}\n` +
            `  list.length   : ${list.length}\n` +
            list.map((c, i) => `  cert[${i}] fp=${c.fingerprint} serial=${c.serialNumber} subj=${c.subjectName}`).join('\n') + '\n'
          )
        } catch { /* non-blocking */ }

        // ── Strategy 1: SHA-256 fingerprint of the certificate ──
        const byFingerprint = list.find((c) => c.fingerprint === targetFingerprint)
        if (byFingerprint) { callback(byFingerprint); return }

        // ── Strategy 2: SHA-1 of c.data ──
        const bySha1 = list.find((c) => getCertSha1(c.data) === leafSha1)
        if (bySha1) { callback(bySha1); return }

        // ── Strategy 3: serial number ──
        const normalize = (s?: string) => (s ?? '').toLowerCase().replace(/^0+/, '')
        const targetSerial = normalize(dbCert.serial_number as string)
        if (targetSerial) {
          const bySerial = list.find((c) => normalize(c.serialNumber) === targetSerial)
          if (bySerial) { callback(bySerial); return }
        }

        // No match found — log and cancel
        try {
          const { appendFileSync: _afs } = require('fs')
          const { join: _pj } = require('path')
          const { app: _app } = require('electron')
          _afs(_pj(_app.getPath('userData'), 'cert_debug.log'),
            `[${new Date().toISOString()}] NO MATCH — all strategies failed\n`)
        } catch { /* non-blocking */ }

        console.error(
          `[ÁureaCert] select-client-certificate: no match for cert id=${data.certId} (${dbCert.alias}).`,
          `targetFingerprint=${targetFingerprint}`,
          `list=${list.map((c) => `${c.fingerprint}|${c.serialNumber}`).join(', ')}`
        )
        // Cancel: decline the handshake instead of sending a wrong certificate.
        callback()
      }

      // Register at APP level (covers main window, popups and cross-origin navigations);
      // the handler itself filters by session so only this portal is affected.
      app.on('select-client-certificate', selectCertHandler)

      // Custom-scheme handoff (Autofirma & co.). Spanish judicial and administrative
      // portals — LexNET above all, but also Cl@ve Firma and @firma — launch the desktop
      // signing application through a custom URL scheme. Chromium inside Electron has no
      // OS protocol handler registered for these, so the navigation dies silently and the
      // signature dialog never appears (escritos cannot be signed or filed). Delegating
      // the URL to the OS lets the installed Autofirma take over, exactly as it would
      // from a normal browser.
      const EXTERNAL_SCHEMES = /^(afirma|afirmagob|autofirma|clavefirma):/i
      const handoffToOs = (url: string): void => {
        pdfLog(`EXTERNAL SCHEME → OS: ${url}`)
        shell.openExternal(url).catch(() => pdfLog(`  → openExternal FAILED for ${url}`))
      }

      const win = new BrowserWindow({
        width: 1280,
        height: 900,
        title: `${dbCert.alias} — ÁureaCert`,
        // plugins:true enables Chromium's built-in PDF viewer (PDFium). Without it,
        // PDFs served inline (e.g. TGSS resolutions) open as a BLANK page. Required
        // both here and on popups below.
        webPreferences: { sandbox: true, partition, plugins: true },
      })

      // Keep any popup the portal opens INSIDE the same partition/session, so the
      // app-level interceptor above also governs its TLS client-certificate request.
      // plugins:true is repeated so PDF resolutions opened in a popup also render.
      win.webContents.setWindowOpenHandler(({ url }) => {
        // Autofirma & co. are launched via window.open() by some portals — hand the URL
        // to the OS instead of trying to open an unusable Chromium window for it.
        if (EXTERNAL_SCHEMES.test(url)) {
          handoffToOs(url)
          return { action: 'deny' }
        }
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 1280,
            height: 900,
            webPreferences: { sandbox: true, partition, plugins: true },
          },
        }
      })

      // NOTA: el manejador de descargas está consolidado en el listener 'will-download'
      // registrado arriba (auto-guarda en resolDir y abre con el visor del SO).
      // El antiguo downloadHandler con dialog.showSaveDialogSync se ha eliminado porque
      // entraba en conflicto: ambos listeners se ejecutaban y el diálogo podía cancelar
      // la descarga que el primer listener ya había iniciado.
      const downloadHandler = (_e: Electron.Event, _item: Electron.DownloadItem): void => { /* consolidado arriba */ }

      // F12 opens DevTools in the portal window for live debugging
      win.webContents.on('before-input-event', (_e, input) => {
        if (input.type === 'keyDown' && input.key === 'F12') win.webContents.openDevTools()
      })
      // Log every navigation inside the portal so we know exactly what URL the resolution opens
      win.webContents.on('will-navigate', (e, url) => {
        pdfLog(`NAVIGATE ${url}`)
        if (EXTERNAL_SCHEMES.test(url)) {
          e.preventDefault()
          handoffToOs(url)
        }
      })
      win.webContents.on('did-navigate', (_e, url) => pdfLog(`DID-NAVIGATE ${url}`))
      win.webContents.on('did-navigate-in-page', (_e, url) => pdfLog(`SPA-NAVIGATE ${url}`))
      // Log popups and enable F12 in them too
      win.webContents.on('did-create-window', (childWin) => {
        pdfLog(`POPUP CREATED url=${childWin.webContents.getURL()}`)
        childWin.webContents.on('before-input-event', (_e, input) => {
          if (input.type === 'keyDown' && input.key === 'F12') childWin.webContents.openDevTools()
        })
        childWin.webContents.on('will-navigate', (e, url) => {
          pdfLog(`POPUP NAVIGATE ${url}`)
          if (EXTERNAL_SCHEMES.test(url)) {
            e.preventDefault()
            handoffToOs(url)
          }
        })
        childWin.webContents.on('did-navigate', (_e, url) => pdfLog(`POPUP DID-NAVIGATE ${url}`))
        childWin.webContents.on('did-finish-load', () => pdfLog(`POPUP LOADED ${childWin.webContents.getURL()}`))
      })

      // Prevent any portal page from blocking the window close with a beforeunload dialog
      win.webContents.on('will-prevent-unload', (event) => {
        event.preventDefault()
      })

      win.on('closed', () => {
        try { app.removeListener('select-client-certificate', selectCertHandler) } catch { /* ignore */ }
        cleanup()
      })

      // Auto-click the certificate access button once the portal landing page loads.
      // The flag prevents re-firing on subsequent navigations (hash changes, AJAX
      // reloads, SPA transitions) which would create a scroll/click loop on sites
      // like DEHU or the FNMT renewal wizard.
      let initialLoadDone = false
      win.webContents.on('did-finish-load', () => {
        if (initialLoadDone) return
        initialLoadDone = true
        win.webContents.executeJavaScript(`
          (function() {
            // Use specific selectors only — avoid broad href patterns like
            // a[href*="certificado"] that match navigation menus and breadcrumbs
            // causing an infinite click→navigate→did-finish-load loop.
            const selectors = [
              'button[id*="cert"]',
              'a[id*="cert"]',
              '[data-id="cert"]',
              '.acceso-certificado',
            ]
            for (const sel of selectors) {
              const el = document.querySelector(sel)
              if (el) { el.click(); break }
            }
          })()
        `).catch(() => { /* page may not support JS injection */ })
      })

      win.loadURL(data.url)

      getDb().prepare(`
        INSERT INTO audit_log (certificate_id, certificate_alias, client_name, action, url)
        VALUES (?, ?, ?, 'portal_access', ?)
      `).run(data.certId, dbCert.alias, dbCert.client_name ?? null, data.url)

      return { success: true }
    } catch (err) {
      cleanup()
      throw err
    }
  })

  ipcMain.handle('certificates:cleanOsStore', async () => {
    return cleanOsStore()
  })

  ipcMain.handle('certificates:scanOsStore', async () => {
    if (process.platform === 'win32') return scanWindowsCertStore()
    return []
  })

  // Instala el certificado en el navegador / llavero de este equipo de forma permanente.
  ipcMain.handle('certificates:installOnDevice', async (_, data: { certId: number; masterPassword: string }) => {
    if (process.platform !== 'win32' && process.platform !== 'darwin') {
      throw new Error('Solo disponible en Windows y Mac')
    }
    const dbCert = getDb().prepare('SELECT * FROM certificates WHERE id = ?').get(data.certId) as Record<string, string> | undefined
    if (!dbCert) throw new Error('Certificado no encontrado')

    let p12Buffer: Buffer
    try {
      p12Buffer = decryptP12(dbCert.encrypted_p12, dbCert.iv, dbCert.salt, data.masterPassword)
    } catch {
      throw new Error('Contraseña maestra incorrecta')
    }
    const leafSha1 = crypto.createHash('sha1').update(getLeafDer(p12Buffer, data.masterPassword)).digest('hex')
    const result = await withTempPfx(p12Buffer, data.masterPassword, (pfxPath, pfxPassword) =>
      broker.installPermanently(leafSha1, pfxPath, pfxPassword)
    )

    getDb().prepare(`
      INSERT INTO audit_log (certificate_id, certificate_alias, client_name, action)
      VALUES (?, ?, (SELECT name FROM clients WHERE id = ?), 'install_on_device')
    `).run(data.certId, dbCert.alias, dbCert.client_id)

    return result
  })

  ipcMain.handle('certificates:importFromOsStore', async (_, data: {
    thumbprint: string
    alias: string
    clientId: number | null
    masterPassword: string
    password?: string
  }) => {
    if (process.platform !== 'win32') throw new Error('Solo disponible en Windows')
    return importCertFromWindowsStore(data.thumbprint, data.alias, data.clientId, data.masterPassword, data.password)
  })
}

async function scanWindowsCertStore(): Promise<unknown[]> {
  try {
    // Detect exportability for both legacy CAPI keys and modern CNG keys (FNMT, AEAT, etc.)
    // Note: CNG certs with Export Policy = 0 are shown as exportable='cng_locked' — the import
    // function can still handle them by forcing the policy to 3 before exporting.
    const psScript = `
$certs = Get-ChildItem Cert:\\CurrentUser\\My | Where-Object { $_.HasPrivateKey }
$result = foreach ($c in $certs) {
    $exportable = try {
        # Legacy CAPI
        $e = $c.PrivateKey.CspKeyContainerInfo.Exportable
        if ($null -ne $e) { $e }
        else {
            # Modern CNG RSA
            $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c)
            if ($rsa -is [System.Security.Cryptography.RSACng]) {
                try {
                    $prop = $rsa.Key.GetProperty('Export Policy', [System.Security.Cryptography.CngPropertyOptions]::None)
                    $val = [System.BitConverter]::ToInt32($prop.GetValue(), 0)
                    if (($val -band 1) -ne 0) { $true } else { 'cng_locked' }
                } catch { 'cng_locked' }
            } else {
                # CNG ECDSA or unknown
                $ec = [System.Security.Cryptography.X509Certificates.ECDsaCertificateExtensions]::GetECDsaPrivateKey($c)
                if ($ec -is [System.Security.Cryptography.ECDsaCng]) {
                    try {
                        $prop = $ec.Key.GetProperty('Export Policy', [System.Security.Cryptography.CngPropertyOptions]::None)
                        $val = [System.BitConverter]::ToInt32($prop.GetValue(), 0)
                        if (($val -band 1) -ne 0) { $true } else { 'cng_locked' }
                    } catch { 'cng_locked' }
                } else { 'unknown' }
            }
        }
    } catch { 'unknown' }
    [PSCustomObject]@{
        Thumbprint   = $c.Thumbprint
        Subject      = $c.Subject
        Issuer       = $c.Issuer
        NotBefore    = $c.NotBefore.ToString('yyyy-MM-ddTHH:mm:ss')
        NotAfter     = $c.NotAfter.ToString('yyyy-MM-ddTHH:mm:ss')
        HasPrivateKey = $c.HasPrivateKey
        Exportable   = $exportable
    }
}
$result | ConvertTo-Json -Compress -Depth 3
`
    const psEncoded = Buffer.from(psScript, 'utf16le').toString('base64')
    const { stdout } = await execAsync(
      `powershell -NonInteractive -EncodedCommand ${psEncoded}`,
      { encoding: 'utf8', timeout: 90000 }  // 90s: 150 certs × CNG introspection can be slow
    )
    const raw = JSON.parse(stdout.trim())
    return Array.isArray(raw) ? raw : [raw]
  } catch {
    return []
  }
}

async function importCertFromWindowsStore(
  thumbprint: string,
  alias: string,
  clientId: number | null,
  masterPassword: string,
  _certPassword?: string
): Promise<unknown> {
  const tempPass = crypto.randomBytes(16).toString('hex')
  const tempPath = join(tmpdir(), `aurea-${Date.now()}.pfx`)

  try {
    // PowerShell script that:
    // 1. Locates the cert by thumbprint
    // 2. Attempts to mark the CNG private key as exportable (needed for modern FNMT certs)
    //    — works without admin rights for keys stored in the user profile
    // 3. Falls back to legacy CAPI exportability detection for older certs
    // 4. Exports to a temporary PFX with a random password
    const psScript = `
$ErrorActionPreference = 'Stop'
$cert = Get-ChildItem -Path 'Cert:\\CurrentUser\\My\\${thumbprint}'
if (-not $cert) { throw 'Certificado no encontrado en el almacen' }

# Try to mark CNG RSA key as exportable (FNMT and modern certs use CNG)
try {
    $rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
    if ($rsa -is [System.Security.Cryptography.RSACng]) {
        $policyBytes = [System.BitConverter]::GetBytes([int]3)
        $exportPolicy = New-Object System.Security.Cryptography.CngProperty(
            'Export Policy', $policyBytes, [System.Security.Cryptography.CngPropertyOptions]::Persist)
        $rsa.Key.SetProperty($exportPolicy)
    }
} catch {}

# Try to mark CNG ECDSA key as exportable (for EC certificates)
try {
    $ecdsa = [System.Security.Cryptography.X509Certificates.ECDsaCertificateExtensions]::GetECDsaPrivateKey($cert)
    if ($ecdsa -is [System.Security.Cryptography.ECDsaCng]) {
        $policyBytes = [System.BitConverter]::GetBytes([int]3)
        $exportPolicy = New-Object System.Security.Cryptography.CngProperty(
            'Export Policy', $policyBytes, [System.Security.Cryptography.CngPropertyOptions]::Persist)
        $ecdsa.Key.SetProperty($exportPolicy)
    }
} catch {}

$p = ConvertTo-SecureString -String '${tempPass}' -Force -AsPlainText
Export-PfxCertificate -Cert $cert -FilePath '${tempPath.replace(/\\/g, '\\\\')}' -Password $p | Out-Null
`
    // Use -EncodedCommand to avoid escaping issues with paths and special chars
    const psEncoded = Buffer.from(psScript, 'utf16le').toString('base64')
    try {
      await execAsync(
        `powershell -NonInteractive -EncodedCommand ${psEncoded}`,
        { encoding: 'utf8', timeout: 30000 }
      )
    } catch (psErr: any) {
      const detail = (psErr.stderr as string || '').trim() || (psErr.stdout as string || '').trim() || psErr.message || 'Error desconocido'
      throw new Error(`PowerShell: ${detail.replace(/\r?\n/g, ' ').slice(0, 300)}`)
    }

    const buffer = readFileSync(tempPath)
    const info = parseP12Info(buffer, tempPass)
    // Re-package so inner P12 password equals masterPassword — required for OS store install later
    const repackaged = repackageP12(buffer, tempPass, masterPassword)
    const { encrypted, iv, salt } = encryptP12(repackaged, masterPassword)

    const result = getDb().prepare(`
      INSERT INTO certificates
        (client_id, alias, issuer, serial_number, subject, valid_from, valid_to,
         encrypted_p12, iv, salt, fingerprint, source)
      VALUES
        (@clientId, @alias, @issuer, @serialNumber, @subject, @validFrom, @validTo,
         @encrypted, @iv, @salt, @fingerprint, 'os_store')
    `).run({
      clientId,
      alias,
      issuer: info.issuer,
      serialNumber: info.serialNumber,
      subject: info.subject,
      validFrom: info.validFrom,
      validTo: info.validTo,
      encrypted,
      iv,
      salt,
      fingerprint: info.fingerprint,
    })

    getDb().prepare(`
      INSERT INTO audit_log (certificate_id, certificate_alias, client_name, action)
      VALUES (?, ?, (SELECT name FROM clients WHERE id = ?), 'import_os_store')
    `).run(result.lastInsertRowid, alias, clientId)

    return getDb().prepare('SELECT * FROM certificates WHERE id = ?').get(result.lastInsertRowid)
  } finally {
    try { unlinkSync(tempPath) } catch { /* temp file cleanup */ }
  }
}
