import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from './lib/supabase'
import { rankTeams, bonusDiff } from './lib/rank'

// Bonusová otázka = rozstrel pri rovnosti bodov. Zbierame ju ručne: správna hodnota + tip každého tímu.
// Poradie (projektor, výsledky, príspevok na FB/IG) pri rovnosti bodov rozhoduje menší rozdiel od správnej hodnoty.

type T = { id: string; name: string; bonus_guess: number | null }
const num = (v: string): number | null => { const n = Number(v.replace(/\s/g, '').replace(',', '.')); return v.trim() && Number.isFinite(n) ? n : null }
const fmtN = (n: number | null) => (n == null ? '' : String(n).replace('.', ','))

export function BonusModal({ quizId, title, onClose }: { quizId: string; title: string; onClose: () => void }) {
  const [teams, setTeams] = useState<T[]>([])
  const [totals, setTotals] = useState<Map<string, number>>(new Map())
  const [answer, setAnswer] = useState<string>('')
  const [ready, setReady] = useState(false)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')

  const load = useCallback(async () => {
    const [t, q, r] = await Promise.all([
      supabase.from('teams').select('id, name, bonus_guess').eq('quiz_id', quizId),
      supabase.from('quizzes').select('bonus_answer').eq('id', quizId).single(),
      supabase.from('rounds').select('id').eq('quiz_id', quizId),
    ])
    const { data: sc } = await supabase.from('scores').select('team_id, score').in('round_id', (r.data ?? []).map((x) => x.id))
    const tot = new Map<string, number>()
    for (const s of sc ?? []) tot.set(s.team_id, (tot.get(s.team_id) ?? 0) + Number(s.score))
    setTeams((t.data ?? []) as T[]); setTotals(tot)
    setAnswer(fmtN(q.data?.bonus_answer ?? null)); setReady(true)
  }, [quizId])
  useEffect(() => { load() }, [load])

  async function saveAnswer() {
    const { error } = await supabase.rpc('set_bonus_answer', { p_quiz_id: quizId, p_answer: num(answer) })
    setMsg(error ? '⚠ ' + error.message : '✓ uložené'); if (!error) load()
  }
  async function saveGuess(t: T) {
    const raw = draft[t.id]
    if (raw === undefined) return
    const v = num(raw)
    if (v === t.bonus_guess) { setDraft((d) => { const n = { ...d }; delete n[t.id]; return n }); return }
    const { error } = await supabase.rpc('set_bonus_guess', { p_team_id: t.id, p_guess: v })
    setMsg(error ? '⚠ ' + error.message : '✓ uložené')
    if (!error) { setTeams((ts) => ts.map((x) => (x.id === t.id ? { ...x, bonus_guess: v } : x))); setDraft((d) => { const n = { ...d }; delete n[t.id]; return n }) }
  }

  const ans = num(answer)
  const rows = useMemo(() => {
    const list = teams.filter((t) => totals.has(t.id)).map((t) => ({ ...t, total: totals.get(t.id)!, bonusDiff: bonusDiff(t.bonus_guess, ans) }))
    return rankTeams(list.map((x) => ({ ...x, name: x.name })))
  }, [teams, totals, ans])
  const tiedTotals = new Set(rows.filter((r, i) => rows.some((o, j) => j !== i && o.total === r.total)).map((r) => r.total))

  return (
    <div className="modal-overlay">
      <div className="modal social-modal">
        <div className="modal-head">
          <strong>🎯 Bonusová otázka · {title}</strong>
          <button className="button button-small button-ghost" onClick={onClose}>Zavrieť</button>
        </div>
        {!ready ? <p className="muted">Načítavam…</p> : (
          <div className="bonus-body">
            <p className="hint">Pri rovnosti bodov rozhoduje menší rozdiel od správnej hodnoty. Poradie na projektore, vo výsledkoch aj v príspevku sa upraví samo. Tímy s rovnakými bodmi sú označené 🟰.</p>
            <label className="form" style={{ margin: '8px 0' }}>Správna hodnota
              <input inputMode="decimal" value={answer} onChange={(e) => setAnswer(e.target.value)} onBlur={saveAnswer} placeholder="napr. 2930" />
            </label>
            <div className="table-wrap">
              <table className="regs">
                <thead><tr><th>#</th><th>Tím</th><th>Body</th><th>Tip</th><th>Rozdiel</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={tiedTotals.has(r.total) ? 'tie' : ''}>
                      <td>{r.place}.</td>
                      <td><strong>{r.name}</strong> {tiedTotals.has(r.total) && '🟰'}</td>
                      <td>{String(r.total).replace('.5', '½')}</td>
                      <td><input inputMode="decimal" style={{ width: 110 }} value={draft[r.id] ?? fmtN(r.bonus_guess)} onChange={(e) => setDraft((d) => ({ ...d, [r.id]: e.target.value }))} onBlur={() => saveGuess(r)} /></td>
                      <td>{r.bonusDiff == null ? '–' : fmtN(r.bonusDiff)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">{msg}</p>
          </div>
        )}
      </div>
    </div>
  )
}
