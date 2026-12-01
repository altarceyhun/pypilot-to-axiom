// Which pypilot mode stands for which key. pypilot reports its modes apart
// from engaged/standby: compass, gps (heading modes), nav (the route), wind
// and true wind.

export type Family = 'auto' | 'wind' | 'route'

const KNOWN: Record<string, Family> = {
  compass: 'auto',
  gps: 'auto',
  nav: 'route',
  wind: 'wind',
  'true wind': 'wind'
}

// The kind of a mode. Unknown modes count as heading modes, the safe guess
// for what the head shows.
export function familyOf(mode: string | null): Family | undefined {
  if (mode === null) return undefined
  return KNOWN[mode.toLowerCase()]
}

export const isTrueWind = (mode: string | null): boolean => mode !== null && /true/i.test(mode)

export interface Choice {
  family: Family
  // the setting for that kind of mode
  headingMode?: 'compass' | 'gps' | 'keep'
  windMode?: 'apparent' | 'true' | 'keep'
}

// The pypilot mode to engage for a key: the setting's mode when pypilot
// offers it (or offers nothing yet); keep stays in the current mode of that
// kind.
export function chooseMode(c: Choice, offered: string[], current: string | null): string {
  const has = (m: string) => offered.length === 0 || offered.includes(m)
  if (c.family === 'auto') {
    const want = c.headingMode ?? 'compass'
    if (want === 'keep' && current !== null && familyOf(current) === 'auto') return current
    const name = want === 'keep' ? 'compass' : want
    return has(name) ? name : 'compass'
  }
  if (c.family === 'wind') {
    const want = c.windMode ?? 'apparent'
    if (want === 'keep' && current !== null && familyOf(current) === 'wind') return current
    return want === 'true' ? 'true wind' : 'wind'
  }
  return 'nav'
}
