export type ThemeChoice = 'system' | 'light' | 'dark'

const KEY = 'aurea-theme'
const systemDark = window.matchMedia('(prefers-color-scheme: dark)')

export function getTheme(): ThemeChoice {
  const stored = localStorage.getItem(KEY)
  return stored === 'light' || stored === 'dark' ? stored : 'system'
}

function apply(): void {
  const choice = getTheme()
  const dark = choice === 'dark' || (choice === 'system' && systemDark.matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}

export function setTheme(choice: ThemeChoice): void {
  localStorage.setItem(KEY, choice)
  apply()
}

export function initTheme(): void {
  apply()
  systemDark.addEventListener('change', apply)
}
