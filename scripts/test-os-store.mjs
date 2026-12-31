/**
 * Pruebas de la regla "la app solo borra lo que ella ha añadido".
 *
 *   npm test                 lógica, con un almacén simulado (cualquier sistema)
 *   npm test -- --real       además contra el almacén real de Windows o macOS,
 *                            con certificados de prueba que se eliminan al terminar
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import forge from 'node-forge'

const dir = mkdtempSync(join(tmpdir(), 'aurea-test-'))
const bundle = join(dir, 'os-store.mjs')
await build({ entryPoints: ['electron/handlers/os-store.ts'], outfile: bundle, format: 'esm', platform: 'node' })
const { CertBroker, windowsAdapter, macAdapter } = await import(pathToFileURL(bundle).href)

let passed = 0
async function test(name, fn) {
  await fn()
  passed++
  console.log('  ✓', name)
}

// ── Lógica ───────────────────────────────────────────────────────────────────
const A = 'A'.repeat(40)

function fake(initial = {}) {
  const store = new Map(Object.entries(initial))
  const removed = []
  let pending
  const os = {
    probe: async (s) => store.get(s) ?? 'absent',
    install: async () => { store.set(pending, 'identity') },
    remove: async (s) => { removed.push(s); store.delete(s) },
  }
  const rows = new Set()
  const ledger = { add: (s) => rows.add(s), delete: (s) => rows.delete(s), all: () => [...rows] }
  const broker = new CertBroker(os, ledger)
  const borrow = (s) => { pending = s; return broker.borrow(s, 'x.pfx', 'p') }
  return { store, removed, rows, os, ledger, broker, borrow, setPending: (s) => { pending = s } }
}

console.log('Lógica')
await test('un certificado que ya estaba no se toca nunca', async () => {
  const f = fake({ [A]: 'identity' })
  const lease = await f.borrow(A)
  assert.equal(lease.installed, false)
  await lease.release()
  await f.broker.cleanLeftovers()
  assert.deepEqual(f.removed, [])
  assert.equal(f.store.get(A), 'identity')
})

await test('el que añade la app se retira al cerrar', async () => {
  const f = fake()
  const lease = await f.borrow(A)
  assert.equal(lease.installed, true)
  await lease.release()
  assert.deepEqual(f.removed, [A])
  assert.equal(f.rows.size, 0)
})

await test('con dos ventanas abiertas, se retira al cerrar la última', async () => {
  const f = fake()
  const [one, two] = await Promise.all([f.borrow(A), f.borrow(A)])
  await one.release()
  await one.release() // cerrar dos veces la misma no cuenta
  await f.broker.cleanLeftovers()
  assert.deepEqual(f.removed, [])
  await two.release()
  assert.deepEqual(f.removed, [A])
})

for (const presence of ['unknown', 'cert-only']) {
  await test(`ante la duda (${presence}) no se borra`, async () => {
    const f = fake({ [A]: presence })
    const lease = await f.borrow(A)
    await lease.release()
    await f.broker.cleanLeftovers()
    assert.deepEqual(f.removed, [])
  })
}

await test('los restos de un cierre brusco se limpian al arrancar', async () => {
  const f = fake({ [A]: 'identity' })
  f.rows.add(A)
  assert.deepEqual(await f.broker.cleanLeftovers(), { cleaned: 1 })
  assert.deepEqual(f.removed, [A])
})

await test('instalado a petición del usuario, se queda', async () => {
  const f = fake()
  const lease = await f.borrow(A)
  f.setPending(A)
  await f.broker.installPermanently(A, 'x.pfx', 'p')
  await lease.release()
  await f.broker.cleanLeftovers()
  assert.equal(f.store.get(A), 'identity')
})

await test('si el sistema no deja quitarlo, se reintenta más tarde', async () => {
  const f = fake()
  const lease = await f.borrow(A)
  const remove = f.os.remove
  f.os.remove = async () => { throw new Error('ocupado') }
  await lease.release()
  assert.equal(f.rows.size, 1)
  f.os.remove = remove
  assert.deepEqual(await f.broker.cleanLeftovers(), { cleaned: 1 })
})

// ── Actualizador ─────────────────────────────────────────────────────────────
const updateBundle = join(dir, 'update-logic.mjs')
await build({ entryPoints: ['electron/handlers/update-logic.ts'], outfile: updateBundle, format: 'esm', platform: 'node' })
const { isNewer, pickAsset, isTrusted, REPO } = await import(pathToFileURL(updateBundle).href)
const asset = (name, extra = {}) => ({
  name,
  size: 1,
  digest: `sha256:${'a'.repeat(64)}`,
  browser_download_url: `https://github.com/${REPO}/releases/download/v1.0.28/${name}`,
  ...extra,
})
const assets = [asset('Aurea.Certificados-1.0.28-arm64.dmg'), asset('Aurea.Certificados.Setup.1.0.28.exe')]

console.log('Actualizador')
await test('solo avisa de versiones posteriores', async () => {
  assert.equal(isNewer('v1.0.28', '1.0.27'), true)
  assert.equal(isNewer('v1.0.100', '1.0.99'), true)
  assert.equal(isNewer('v1.0.27', '1.0.27'), false)
  assert.equal(isNewer('v1.0.9', '1.0.27'), false)
  assert.equal(isNewer('borrador', '1.0.27'), false)
})
await test('elige el instalador de cada sistema', async () => {
  assert.match(pickAsset(assets, 'win32', 'x64').name, /\.exe$/)
  assert.match(pickAsset(assets, 'darwin', 'arm64').name, /arm64\.dmg$/)
  assert.equal(pickAsset(assets, 'darwin', 'x64'), undefined)
})
await test('rechaza descargas sin huella o de otro origen', async () => {
  assert.equal(isTrusted(assets[0]), true)
  assert.equal(isTrusted(asset('a.exe', { digest: null })), false)
  assert.equal(isTrusted(asset('a.exe', { browser_download_url: 'https://example.com/a.exe' })), false)
  assert.equal(isTrusted(asset('..\\a.exe')), false)
})

// ── Almacén real ─────────────────────────────────────────────────────────────
function makePfx(name) {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01' + forge.util.bytesToHex(forge.random.getBytesSync(8))
  cert.validity.notBefore = new Date(Date.now() - 86_400_000)
  cert.validity.notAfter = new Date(Date.now() + 86_400_000)
  cert.setSubject([{ name: 'commonName', value: name }])
  cert.setIssuer([{ name: 'commonName', value: name }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const password = forge.util.bytesToHex(forge.random.getBytesSync(12))
  const pfx = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, { algorithm: '3des' })
  const path = join(dir, `${name}.pfx`)
  writeFileSync(path, Buffer.from(forge.asn1.toDer(pfx).getBytes(), 'binary'))
  const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary')
  return { path, password, sha1: createHash('sha1').update(der).digest('hex').toUpperCase() }
}

if (process.argv.includes('--real')) {
  assert.ok(['win32', 'darwin'].includes(process.platform), '--real necesita Windows o macOS')
  console.log(`Almacén real (${process.platform})`)

  let os
  let restore = () => {}
  if (process.platform === 'darwin') {
    // Llavero desechable: la prueba no toca el del usuario.
    const keychain = join(dir, 'aurea-test.keychain-db')
    const security = (...args) => execFileSync('security', args, { encoding: 'utf8' })
    const previous = security('list-keychains', '-d', 'user').split('\n').map((l) => l.trim().replace(/"/g, '')).filter(Boolean)
    security('create-keychain', '-p', 'test', keychain)
    security('set-keychain-settings', keychain)
    security('unlock-keychain', '-p', 'test', keychain)
    security('list-keychains', '-d', 'user', '-s', keychain, ...previous)
    restore = () => {
      security('list-keychains', '-d', 'user', '-s', ...previous)
      security('delete-keychain', keychain)
    }
    os = macAdapter(keychain)
  } else {
    os = windowsAdapter()
  }

  const rows = new Set()
  const ledger = { add: (s) => rows.add(s), delete: (s) => rows.delete(s), all: () => [...rows] }
  const broker = new CertBroker(os, ledger)
  const mine = makePfx('aurea-prueba-del-usuario')
  const theirs = makePfx('aurea-prueba-de-la-app')

  try {
    await test('el certificado del usuario sobrevive a usar la app', async () => {
      assert.equal(await os.probe(mine.sha1), 'absent')
      await os.install(mine.path, mine.password, false) // lo pone "el usuario"
      assert.equal(await os.probe(mine.sha1), 'identity')
      const lease = await broker.borrow(mine.sha1, mine.path, mine.password)
      assert.equal(lease.installed, false)
      await lease.release()
      await broker.cleanLeftovers()
      assert.equal(await os.probe(mine.sha1), 'identity')
    })

    await test('el certificado prestado desaparece al cerrar', async () => {
      assert.equal(await os.probe(theirs.sha1), 'absent')
      const lease = await broker.borrow(theirs.sha1, theirs.path, theirs.password)
      assert.equal(lease.installed, true)
      assert.equal(await os.probe(theirs.sha1), 'identity')
      await lease.release()
      assert.equal(await os.probe(theirs.sha1), 'absent')
      assert.equal(await os.probe(mine.sha1), 'identity')
    })

    await test('instalar en el navegador es permanente', async () => {
      await broker.installPermanently(theirs.sha1, theirs.path, theirs.password)
      await broker.cleanLeftovers()
      assert.equal(await os.probe(theirs.sha1), 'identity')
    })
  } finally {
    // Solo certificados de prueba generados arriba.
    await os.remove(mine.sha1).catch(() => {})
    await os.remove(theirs.sha1).catch(() => {})
    restore()
  }
}

rmSync(dir, { recursive: true, force: true })
console.log(`\n${passed} pruebas superadas`)
