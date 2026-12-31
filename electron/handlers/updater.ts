import { app, ipcMain, net, shell } from 'electron'
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { once } from 'events'
import { createWriteStream, renameSync, rmSync } from 'fs'
import { join } from 'path'
import { REPO, isNewer, isTrusted, pickAsset, type ReleaseAsset } from './update-logic'

interface Release {
  tag_name: string
  html_url: string
  assets: ReleaseAsset[]
}

let downloading = false

async function latestRelease(): Promise<Release> {
  const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AureaCert' },
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`No se pudo consultar la última versión (${res.status})`)
  return (await res.json()) as Release
}

async function check() {
  const release = await latestRelease()
  const current = app.getVersion()
  const asset = pickAsset(release.assets, process.platform, process.arch)
  return {
    current,
    latest: release.tag_name.replace(/^v/, ''),
    available: isNewer(release.tag_name, current),
    installable: !!asset && isTrusted(asset),
    pageUrl: release.html_url,
  }
}

async function download(asset: ReleaseAsset, onProgress: (percent: number) => void): Promise<string> {
  const target = join(app.getPath('downloads'), asset.name)
  const partial = `${target}.descarga`
  const res = await net.fetch(asset.browser_download_url, { headers: { 'User-Agent': 'AureaCert' } })
  if (!res.ok || !res.body) throw new Error(`La descarga ha fallado (${res.status})`)

  const hash = createHash('sha256')
  const file = createWriteStream(partial)
  const reader = res.body.getReader()
  let received = 0
  let lastPercent = -1
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      if (!file.write(value)) await once(file, 'drain')
      received += value.length
      const percent = Math.min(100, Math.floor((received / asset.size) * 100))
      if (percent !== lastPercent) onProgress((lastPercent = percent))
    }
    file.end()
    await once(file, 'finish')
    if (`sha256:${hash.digest('hex')}` !== asset.digest) {
      throw new Error('El archivo descargado no coincide con el publicado. No se ha instalado nada.')
    }
    rmSync(target, { force: true })
    renameSync(partial, target)
    return target
  } catch (err) {
    file.destroy()
    rmSync(partial, { force: true })
    throw err
  }
}

export function registerUpdateHandlers(): void {
  ipcMain.handle('update:check', () => check())

  ipcMain.handle('update:install', async (event) => {
    if (downloading) throw new Error('Ya hay una descarga en curso')
    downloading = true
    try {
      const release = await latestRelease()
      const asset = pickAsset(release.assets, process.platform, process.arch)
      if (!isNewer(release.tag_name, app.getVersion()) || !asset || !isTrusted(asset)) {
        throw new Error('No hay ningún instalador nuevo para este equipo')
      }
      const file = await download(asset, (percent) => event.sender.send('update:progress', percent))

      if (process.platform === 'win32') {
        const installer = spawn(file, [], { detached: true, stdio: 'ignore' })
        await once(installer, 'spawn')
        installer.unref()
        setTimeout(() => app.quit(), 800)
        return { step: 'installing' as const }
      }

      // macOS: se abre el .dmg y el usuario arrastra la app a Aplicaciones
      const problem = await shell.openPath(file)
      if (problem) throw new Error(`No se pudo abrir el instalador: ${problem}`)
      return { step: 'drag' as const }
    } finally {
      downloading = false
    }
  })

  ipcMain.handle('app:quit', () => app.quit())
}
