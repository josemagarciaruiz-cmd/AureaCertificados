/** Lógica pura del actualizador (sin Electron) para poder probarla. */
export const REPO = 'josemagarciaruiz-cmd/AureaCertificados'

export interface ReleaseAsset {
  name: string
  size: number
  digest?: string | null
  browser_download_url: string
}

/** true si `latest` es una versión posterior a `current` (formato x.y.z, con o sin "v"). */
export function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim())?.slice(1).map(Number)
  const a = parse(latest)
  const b = parse(current)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return false
}

/** Instalador que corresponde a este equipo. */
export function pickAsset(assets: ReleaseAsset[], platform: string, arch: string): ReleaseAsset | undefined {
  if (platform === 'win32') return assets.find((a) => a.name.endsWith('.exe'))
  if (platform === 'darwin') return assets.find((a) => a.name.endsWith(`-${arch}.dmg`))
  return undefined
}

/** Solo se descarga de las publicaciones de este repositorio y con huella que verificar. */
export function isTrusted(asset: ReleaseAsset): boolean {
  return (
    asset.browser_download_url.startsWith(`https://github.com/${REPO}/releases/download/`) &&
    /^sha256:[0-9a-f]{64}$/.test(asset.digest ?? '') &&
    /^[\w.\- ]+\.(exe|dmg)$/.test(asset.name)
  )
}
