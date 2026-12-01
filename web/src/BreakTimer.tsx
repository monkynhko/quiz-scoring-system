import { useEffect, useRef, useState } from 'react'
import { supabase } from './lib/supabase'

// Prestávkový časovač. Koniec sa ukladá v databáze (quizzes.break_ends_at, serverový čas), takže ide naraz na všetkých obrazovkách.

export type BreakState = { endsAt: number | null; offset: number }   // offset = serverový čas − čas tohto zariadenia (ms)

export function useBreak(quizId: string | null, pollMs = 2500): { state: BreakState; left: number | null; refresh: () => void } {
  const [state, setState] = useState<BreakState>({ endsAt: null, offset: 0 })
  const [, setTick] = useState(0)
  async function refresh() {
    const t0 = Date.now()
    const { data } = await supabase.rpc('break_state', { p_quiz_id: quizId })
    if (!data) return
    const d = data as { ends_at: string | null; now: string }
    const mid = (t0 + Date.now()) / 2
    setState({ endsAt: d.ends_at ? new Date(d.ends_at).getTime() : null, offset: new Date(d.now).getTime() - mid })
  }
  useEffect(() => {
    refresh()
    const p = setInterval(refresh, pollMs)
    const t = setInterval(() => setTick((n) => n + 1), 250)
    return () => { clearInterval(p); clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quizId])
  const left = state.endsAt == null ? null : state.endsAt - (Date.now() + state.offset)
  return { state, left, refresh }
}

export const fmtLeft = (ms: number) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }

function beep() {
  try {
    const ctx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)()
    ;[0, 0.8, 1.6].forEach((t) => {
      const o = ctx.createOscillator(), g = ctx.createGain()
      o.frequency.value = 880; o.connect(g); g.connect(ctx.destination)
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t)
      g.gain.exponentialRampToValueAtTime(0.5, ctx.currentTime + t + 0.03)
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.5)
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.55)
    })
  } catch { /* zvuk môže byť zablokovaný prehliadačom */ }
}

// Veľký neónový banner na projektor (viditeľný počas prestávky a ~45 s po jej konci)
export function BreakBanner({ quizId }: { quizId: string | null }) {
  const { left } = useBreak(quizId)
  const beeped = useRef(false)
  useEffect(() => {
    if (left != null && left > 0) beeped.current = false
    if (left != null && left <= 0 && left > -5000 && !beeped.current) { beeped.current = true; beep() }
  }, [left])
  if (left == null || left < -45000) return null
  const done = left <= 0
  return (
    <div className={`break-banner ${done ? 'done' : left <= 60000 ? 'low' : ''}`} role="timer">
      <span className="break-label">{done ? 'POKRAČUJEME!' : 'PRESTÁVKA'}</span>
      {!done && <span className="break-time">{fmtLeft(left)}</span>}
    </div>
  )
}

// Ovládanie v Opravovaní
export function BreakControl({ quizId }: { quizId: string }) {
  const { left, refresh } = useBreak(quizId, 4000)
  const [busy, setBusy] = useState(false)
  async function run(sec: number) {
    setBusy(true)
    const { error } = await supabase.rpc('start_break', { p_quiz_id: quizId, p_seconds: sec })
    setBusy(false)
    if (error) { alert('Chyba: ' + error.message); return }
    refresh()
  }
  const active = left != null && left > 0
  return (
    <span className="cta-row break-control">
      {active ? (
        <>
          <strong title="Prestávka beží, zobrazuje sa na projektore">☕ {fmtLeft(left!)}</strong>
          <button className="button button-small button-ghost" disabled={busy} onClick={() => run(Math.round(left! / 1000) + 60)}>+1 min</button>
          <button className="button button-small button-ghost" disabled={busy} onClick={() => run(0)}>Zastaviť</button>
        </>
      ) : (
        <button className="button button-small button-yellow" disabled={busy} onClick={() => run(600)}>☕ Prestávka 10 min</button>
      )}
    </span>
  )
}
