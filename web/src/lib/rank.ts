// Poradie tímov v jednom kvíze: body zostupne, pri rovnosti rozhoduje bonusová otázka (menší rozdiel od správnej hodnoty), potom názov.
export type Rankable = { total: number; name: string; bonusDiff?: number | null }

export const bonusDiff = (guess: number | string | null | undefined, answer: number | string | null | undefined): number | null =>
  guess == null || answer == null ? null : Math.abs(Number(guess) - Number(answer))

const key = (r: Rankable) => (r.bonusDiff == null ? Infinity : r.bonusDiff)

export function rankTeams<T extends Rankable>(rows: T[]): (T & { place: number })[] {
  const sorted = [...rows].sort((a, b) => b.total - a.total || (key(a) === key(b) ? 0 : key(a) < key(b) ? -1 : 1) || a.name.localeCompare(b.name, 'sk'))
  let place = 0, prevT = NaN, prevK = NaN
  return sorted.map((r, i) => {
    const k = key(r)
    if (r.total !== prevT || k !== prevK) { place = i + 1; prevT = r.total; prevK = k }
    return { ...r, place }
  })
}
