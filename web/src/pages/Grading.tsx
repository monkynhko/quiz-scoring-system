import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { time, roundLabel, roundOf } from '../lib/format'
import { Spinner } from '../components'
import { AdminGate } from '../AdminGate'
import { ResultsPostModal } from '../ResultsPostModal'
import { BreakControl } from '../BreakTimer'
import { BonusModal } from '../BonusModal'

// Opravovanie: AI hodnotí hárky na serveri, sem prichádzajú iba pochybné odpovede.
// Každý opravovateľ dostane inú odpoveď (zámok v databáze), súčty počíta databáza.

type Quiz = { id: string; title: string; event_id: string | null; created_at: string; submit_open: boolean; submit_round_id: string | null; submit_closes_at: string | null }
type Round = { id: string; name: string; round_order: number; published_at: string | null; kind: 'sheet' | 'manual'; ai_enabled?: boolean }
type Team = { id: string; name: string }
type Sub = { id: string; team_id: string; status: string; ai_status: string; ai_error: string | null; submitted_at: string; photo_path: string }
type Ev = { id: string; submission_id: string; question_number: number; ocr_text: string | null; correct_answer: string | null; points: number | null; final_points: number | null; needs_review: boolean; review_reason: string | null; reasoning: string | null; box: number[] | null }
type ReviewItem = { id: string; question_number: number; ocr_text: string; correct_answer: string; points: number; confidence: number; reasoning: string | null; review_reason: string | null; box: number[] | null; team_name: string; photo_path: string; topic: string | null; ai_note: string | null }

const fmtPts = (p: number | null | undefined) => (p == null ? '–' : p === 0.5 ? '½' : String(p).replace('.5', '½'))

export default function Grading() {
  return <AdminGate>{() => <GradingScreen />}</AdminGate>
}

function GradingScreen() {
  const [quizzes, setQuizzes] = useState<Quiz[]>()
  const [quizId, setQuizId] = useState<string>()
  const [rounds, setRounds] = useState<Round[]>([])
  const [roundId, setRoundId] = useState<string>()
  const [post, setPost] = useState(false)
  const [bonus, setBonus] = useState(false)

  const loadQuizzes = useCallback(async () => {
    const { data } = await supabase.from('quizzes').select('id, title, event_id, created_at, submit_open, submit_round_id, submit_closes_at').order('created_at', { ascending: false }).limit(30)
    setQuizzes(data as Quiz[])
    setQuizId((cur) => cur ?? (data as Quiz[] | null)?.[0]?.id)
  }, [])
  useEffect(() => { loadQuizzes() }, [loadQuizzes])

  const loadRounds = useCallback(async () => {
    if (!quizId) return
    const { data } = await supabase.from('rounds').select('id, name, round_order, published_at, kind, ai_enabled').eq('quiz_id', quizId).order('round_order')
    setRounds(data as Round[])
    setRoundId((cur) => (data as Round[]).some((r) => r.id === cur) ? cur : (data as Round[])[0]?.id)
  }, [quizId])
  useEffect(() => { loadRounds() }, [loadRounds])

  const quiz = quizzes?.find((q) => q.id === quizId)
  const round = rounds.find((r) => r.id === roundId)
  if (!quizzes) return <Spinner />
  return (
    <div className="grading">
      <div className="admin-bar">
        <select value={quizId} onChange={(e) => { setQuizId(e.target.value); setRoundId(undefined) }}>
          {quizzes.map((q) => <option key={q.id} value={q.id}>{q.title}{q.created_at.startsWith('2000') ? ' (test)' : ''}</option>)}
        </select>
        <span className="cta-row">
          {quiz && !quiz.created_at.startsWith('2000') && <BreakControl quizId={quiz.id} />}
          <a className="button button-small button-ghost" href="/priprava">Príprava kvízu</a>
          {quiz && <button className="button button-small button-ghost" onClick={() => setBonus(true)}>🎯 Bonus</button>}
          {quiz && !quiz.created_at.startsWith('2000') && <button className="button button-small button-ghost" onClick={() => setPost(true)}>🏆 Výsledky na FB/IG</button>}
          <a className="button button-small button-ghost" href={quiz?.created_at.startsWith('2000') ? `/odovzdane?kviz=${quiz.id}` : '/odovzdane'} target="_blank">Kto odovzdal ↗</a>
          <a className="button button-small button-ghost" href={quiz?.created_at.startsWith('2000') ? `/projektor?kviz=${quiz.id}` : '/projektor'} target="_blank">Projektor ↗</a>
        </span>
      </div>
      <nav className="round-tabs">
        {rounds.map((r) => (
          <button key={r.id} className={r.id === roundId ? 'active' : ''} onClick={() => setRoundId(r.id)}>
            {roundLabel(r.name)} {r.kind === 'manual' || r.ai_enabled === false ? '✍️' : ''}{r.published_at ? '📢' : ''}
          </button>
        ))}
      </nav>
      {bonus && quiz && <BonusModal quizId={quiz.id} title={quiz.title} onClose={() => setBonus(false)} />}
      {post && quiz && <ResultsPostModal quiz={quiz} onClose={() => setPost(false)} />}
      {quiz && round ? <RoundPanel key={round.id} quiz={quiz} round={round} onQuizChanged={loadQuizzes} onRoundChanged={loadRounds} /> : <p className="card muted center">Kvíz nemá kolá. Nastavte ich v Príprave kvízu.</p>}
    </div>
  )
}

function RoundPanel({ quiz, round, onQuizChanged, onRoundChanged }: { quiz: Quiz; round: Round; onQuizChanged: () => void; onRoundChanged: () => void }) {
  const [teams, setTeams] = useState<Team[]>([])
  const [subs, setSubs] = useState<Sub[]>([])
  const [older, setOlder] = useState<Record<string, string[]>>({})   // team_id → časy nahradených (starších) odovzdaní
  const [evs, setEvs] = useState<Ev[]>([])
  const [scores, setScores] = useState<Record<string, number>>({})
  const [reviewing, setReviewing] = useState(false)
  const [sheet, setSheet] = useState<Sub>()
  const noAi = round.ai_enabled === false   // kolo bez AI: hárky sa iba odovzdajú, body zadávame ručne
  const [view, setView] = useState<'ai' | 'manual'>(round.kind === 'manual' || noAi ? 'manual' : 'ai')
  const [q, setQ] = useState('')
  const [regrade, setRegrade] = useState(false)

  const load = useCallback(async () => {
    const [t, s, sc, rp] = await Promise.all([
      supabase.from('teams').select('id, name').eq('quiz_id', quiz.id).order('name'),
      supabase.from('answer_submissions').select('id, team_id, status, ai_status, ai_error, submitted_at, photo_path').eq('round_id', round.id).in('status', ['pending', 'reviewed']),
      supabase.from('scores').select('team_id, score').eq('round_id', round.id),
      supabase.from('answer_submissions').select('team_id, submitted_at').eq('round_id', round.id).eq('status', 'replaced').order('submitted_at'),
    ])
    const old: Record<string, string[]> = {}
    for (const x of (rp.data ?? []) as { team_id: string; submitted_at: string }[]) (old[x.team_id] ??= []).push(x.submitted_at)
    setOlder(old)
    const subList = (s.data ?? []) as Sub[]
    setTeams((t.data ?? []) as Team[])
    setSubs(subList)
    setScores(Object.fromEntries(((sc.data ?? []) as { team_id: string; score: number }[]).map((x) => [x.team_id, Number(x.score)])))
    if (subList.length) {
      const { data } = await supabase.from('ai_evaluations')
        .select('id, submission_id, question_number, ocr_text, correct_answer, points, final_points, needs_review, review_reason, reasoning, box')
        .in('submission_id', subList.map((x) => x.id))
      setEvs((data ?? []) as Ev[])
    } else setEvs([])
  }, [quiz.id, round.id])

  useEffect(() => {
    load()
    let t: ReturnType<typeof setTimeout>
    const debounced = () => { clearTimeout(t); t = setTimeout(load, 700) }
    const ch = supabase.channel(`grading-${round.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'answer_submissions', filter: `round_id=eq.${round.id}` }, debounced)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ai_evaluations' }, debounced)
      .subscribe()
    const poll = setInterval(load, 20000) // poistka, keby realtime vypadol
    return () => { supabase.removeChannel(ch); clearInterval(poll); clearTimeout(t) }
  }, [load, round.id])

  const subByTeam = useMemo(() => Object.fromEntries(subs.map((s) => [s.team_id, s])), [subs])
  const openReviews = evs.filter((e) => e.needs_review && e.final_points == null).length
  const fold = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const shown = q.trim() ? teams.filter((t) => fold(t.name).includes(fold(q.trim()))) : teams
  const aiDone = subs.filter((s) => s.ai_status === 'completed').length
  const aiBusy = subs.filter((s) => s.ai_status === 'pending' || s.ai_status === 'processing').length
  const aiFailed = subs.filter((s) => s.ai_status === 'failed')

  return (
    <>
      {round.kind !== 'manual' && <SubmitWindow quiz={quiz} round={round} onChanged={onQuizChanged} />}

      <div className="grading-stats">
        <div><strong>{subs.length}</strong>/{teams.length}<span>odovzdaných</span></div>
        {noAi
          ? <div><strong>✍️</strong><span>bez AI, body ručne</span></div>
          : <>
              <div><strong>{aiDone}</strong>{aiBusy ? <em> +{aiBusy}⏳</em> : null}<span>vyhodnotila AI</span></div>
              <div className={openReviews ? 'warn-box' : ''}><strong>{openReviews}</strong><span>na kontrolu</span></div>
            </>}
        <div><strong>{round.published_at ? '📢' : '–'}</strong><span>{round.published_at ? `zverejnené ${time(round.published_at)}` : 'nezverejnené'}</span></div>
      </div>

      {Object.keys(older).length > 0 && (
        <p className="dup-note">↻ Viackrát odovzdali: {teams.filter((t) => older[t.id]).map((t) => `${t.name} (${older[t.id].length + 1}×, platí posledný o ${subByTeam[t.id] ? time(subByTeam[t.id].submitted_at) : '–'})`).join(' · ')}</p>
      )}

      <div className="cta-row grading-actions">
        <button className={`button ${view === 'ai' ? '' : 'button-ghost'}`} onClick={() => setView('ai')}>📷 {noAi ? 'Hárky' : 'Hárky a AI'}</button>
        <button className={`button ${view === 'manual' ? '' : 'button-ghost'}`} onClick={() => setView('manual')}>✍️ Ručné body</button>
        {!noAi && <button className="button" disabled={!openReviews} onClick={() => setReviewing(true)}>✅ Kontrolovať ({openReviews})</button>}
        {!noAi && <button className="button button-ghost" disabled={!evs.length} onClick={() => setRegrade(true)}>🔁 Prehodnotiť otázku</button>}
        <PublishButton round={round} openReviews={openReviews} aiBusy={aiBusy} missing={teams.length - subs.length} onChanged={onRoundChanged} />
      </div>

      <div className="team-search">
        <input type="search" placeholder="🔍 Hľadať tím…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Hľadať tím" />
        {q && <button className="link" onClick={() => setQ('')}>zrušiť</button>}
      </div>

      {view === 'manual' && <ManualScores round={round} teams={shown} onChanged={load} hasSheet={(id) => !!subByTeam[id]} onOpenSheet={(id) => { const x = subByTeam[id]; if (x) setSheet(x) }} />}

      {view === 'ai' && aiFailed.length > 0 && (
        <p className="alert">AI zlyhala pri {aiFailed.length} hárkoch – skúša to znova automaticky. Posledná chyba: {aiFailed[0].ai_error}</p>
      )}

      {view === 'ai' && <div className="team-grid">
        {shown.length === 0 && <p className="muted">Žiadny tím nezodpovedá „{q}“.</p>}
        {shown.map((t) => {
          const s = subByTeam[t.id]
          const pending = s ? evs.filter((e) => e.submission_id === s.id && e.needs_review && e.final_points == null).length : 0
          const state = !s ? 'none' : s.ai_status === 'skipped' ? 'photo' : s.ai_status !== 'completed' ? (s.ai_status === 'failed' ? 'failed' : 'ai') : pending ? 'review' : 'done'
          return (
            <button key={t.id} className={`team-chip st-${state === 'photo' ? 'done' : state}`} disabled={!s} onClick={() => s && setSheet(s)}>
              <span className="team-chip-name">{t.name}</span>
              <span className="team-chip-state">
                {state === 'none' && 'neodovzdali'}
                {state === 'ai' && '⏳ AI hodnotí'}
                {state === 'failed' && '⚠ AI chyba'}
                {state === 'review' && `${fmtPts(scores[t.id])} b · ${pending} na kontrolu`}
                {state === 'done' && `${fmtPts(scores[t.id])} b ✓`}
                {state === 'photo' && `📷 odovzdané · ${fmtPts(scores[t.id])} b`}
              </span>
              {older[t.id] && <span className="team-chip-note">↻ odovzdané {older[t.id].length + 1}× · platí o {time(s.submitted_at)}</span>}
            </button>
          )
        })}
      </div>}

      {regrade && <RegradeModal round={round} teams={teams} subs={subs} evs={evs} onChanged={load} onClose={() => { setRegrade(false); load() }} />}
      {reviewing && <ReviewQueue roundId={round.id} onClose={() => { setReviewing(false); load() }} />}
      {sheet && <SheetModal noAi={noAi} older={older[sheet.team_id]} sub={sheet} team={teams.find((t) => t.id === sheet.team_id)!} evs={evs.filter((e) => e.submission_id === sheet.id)} onClose={() => { setSheet(undefined); load() }} />}
    </>
  )
}

function SubmitWindow({ quiz, round, onChanged }: { quiz: Quiz; round: Round; onChanged: () => void }) {
  const [secs, setSecs] = useState(300)
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const closes = quiz.submit_closes_at ? new Date(quiz.submit_closes_at).getTime() : 0
  const openHere = quiz.submit_open && quiz.submit_round_id === round.id && closes > now
  const openOther = quiz.submit_open && quiz.submit_round_id !== round.id && closes > now
  const left = Math.max(0, Math.floor((closes - now) / 1000))
  useEffect(() => { if (quiz.submit_open && closes && closes < now) onChanged() }, [closes, now, quiz.submit_open, onChanged])

  const fmt = (s: number) => (s < 60 ? `${s} s` : s % 60 === 0 ? `${s / 60} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} min`)
  const set = async (roundId: string | null, seconds: number) => {
    const { error } = await supabase.rpc('set_submit_window_seconds', { p_quiz_id: quiz.id, p_round_id: roundId, p_seconds: seconds })
    if (error) alert('Chyba: ' + error.message)
    onChanged()
  }
  return (
    <div className={`submit-window card ${openHere ? 'open' : ''}`}>
      {openHere ? (
        <>
          <strong>🔓 Odovzdávanie {roundOf(round.name)} je otvorené</strong> – zatvára sa o {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          <span className="cta-row">
            <button className="button button-small button-ghost" onClick={() => set(round.id, left + 30)}>+30 s</button>
            <button className="button button-small button-danger" onClick={() => set(null, 0)}>Zatvoriť</button>
          </span>
        </>
      ) : (
        <>
          <span>{openOther ? '⚠ Otvorené je odovzdávanie iného kola.' : '🔒 Odovzdávanie je zatvorené.'} Tímy odovzdávajú na <strong>kvizfactory.sk/odovzdat</strong></span>
          <span className="cta-row">
            <select value={secs} onChange={(e) => setSecs(Number(e.target.value))} className="size-select">
              {[30, 60, 90, 120, 180, 300, 480, 600, 900].map((m) => <option key={m} value={m}>{fmt(m)}</option>)}
            </select>
            <button className="button button-small" onClick={() => set(round.id, secs)}>Otvoriť {roundLabel(round.name)}</button>
          </span>
        </>
      )}
    </div>
  )
}

function PublishButton({ round, openReviews, aiBusy, missing, onChanged }: { round: Round; openReviews: number; aiBusy: number; missing: number; onChanged: () => void }) {
  async function toggle() {
    if (!round.published_at) {
      const warn = [openReviews && `${openReviews} odpovedí čaká na kontrolu`, aiBusy && `${aiBusy} hárkov ešte hodnotí AI`, missing > 0 && `${missing} tímov neodovzdalo`].filter(Boolean)
      if (!confirm(`Zverejniť body ${roundOf(round.name)} na projektore a webe?${warn.length ? '\n\nPozor: ' + warn.join(', ') + '.' : ''}`)) return
    } else if (!confirm(`Skryť body ${roundOf(round.name)} z projektora?`)) return
    const { error } = await supabase.rpc('publish_round', { p_round_id: round.id, p_publish: !round.published_at })
    if (error) alert('Chyba: ' + error.message)
    onChanged()
  }
  return round.published_at
    ? <button className="button button-ghost" onClick={toggle}>Skryť z projektora</button>
    : <button className="button button-yellow" onClick={toggle}>📢 Zverejniť kolo</button>
}

// Výrez riadku odpovede z fotky podľa box [ymin, xmin, ymax, xmax] (0–1000)
function Crop({ url, box }: { url: string; box: number[] | null }) {
  const [size, setSize] = useState<{ w: number; h: number }>()
  if (!box) return <img className="crop-full" src={url} alt="Hárok" />
  const y0 = Math.max(0, box[0] - 30), y1 = Math.min(1000, box[2] + 30)
  const ratio = size ? (size.w * 1) / (size.h * ((y1 - y0) / 1000)) : 6
  return (
    <div className="crop" style={{ aspectRatio: String(ratio) }}>
      <img src={url} alt="Odpoveď" onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
        style={{ top: `${-(y0 / (y1 - y0)) * 100}%`, height: `${(1000 / (y1 - y0)) * 100}%` }} />
    </div>
  )
}

const urlCache = new Map<string, string>()
async function signedUrl(path: string) {
  if (urlCache.has(path)) return urlCache.get(path)!
  const { data } = await supabase.storage.from('answer-sheets').createSignedUrl(path, 3600)
  if (data?.signedUrl) urlCache.set(path, data.signedUrl)
  return data?.signedUrl ?? ''
}

function ReviewQueue({ roundId, onClose }: { roundId: string; onClose: () => void }) {
  const [item, setItem] = useState<ReviewItem | null>()
  const [url, setUrl] = useState('')
  const [full, setFull] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(0)

  const next = useCallback(async () => {
    setFull(false)
    const { data, error } = await supabase.rpc('claim_next_review', { p_round_id: roundId })
    if (error) { alert('Chyba: ' + error.message); return }
    const it = data as ReviewItem | null
    if (it) setUrl(await signedUrl(it.photo_path))
    setItem(it)
  }, [roundId])
  useEffect(() => { next() }, [next])

  const decide = useCallback(async (points: number) => {
    if (!item || busy) return
    setBusy(true)
    const { error } = await supabase.rpc('review_answer', { p_eval_id: item.id, p_points: points })
    setBusy(false)
    if (error) { alert('Chyba: ' + error.message); return }
    setDone((d) => d + 1)
    next()
  }, [item, busy, next])

  // klávesy: 1 = správne, H = polovica, 0 = nesprávne, F = celý hárok, Esc = koniec
  const keyRef = useRef(decide)
  keyRef.current = decide
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '1') keyRef.current(1)
      else if (e.key === 'h' || e.key === 'H' || e.key === '5') keyRef.current(0.5)
      else if (e.key === '0') keyRef.current(0)
      else if (e.key === 'f' || e.key === 'F') setFull((f) => !f)
      else if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-overlay">
      <div className="modal review">
        <div className="modal-head">
          <strong>Kontrola odpovedí</strong>
          <span className="muted small">skontrolované: {done}</span>
          <button className="button button-small button-ghost" onClick={onClose}>Zavrieť</button>
        </div>
        {item === undefined && <Spinner />}
        {item === null && <div className="center"><p className="lead">Všetko skontrolované ✓</p><button className="button" onClick={onClose}>Späť</button></div>}
        {item && (
          <>
            <div className="review-meta">
              <strong>{item.team_name}</strong> · otázka {item.question_number}{item.topic ? ` · ${item.topic}` : ''}
              <span className="pill">{item.review_reason}</span>
            </div>
            {url && (full ? <img className="crop-full" src={url} alt="Hárok" /> : <Crop url={url} box={item.box} />)}
            <button className="link small" onClick={() => setFull((f) => !f)}>{full ? 'Zobraziť iba riadok' : 'Zobraziť celý hárok (F)'}</button>
            <dl className="review-dl">
              <dt>Správne</dt><dd><strong>{item.correct_answer}</strong>{item.ai_note && <span className="muted"> · {item.ai_note}</span>}</dd>
              <dt>AI prečítala</dt><dd>{item.ocr_text || <em className="muted">prázdne</em>}</dd>
              <dt>Návrh AI</dt><dd>{fmtPts(item.points)} b – {item.reasoning}</dd>
            </dl>
            <div className="review-buttons">
              <button className="rb rb-yes" disabled={busy} onClick={() => decide(1)}>✓ 1 bod<small>kláves 1</small></button>
              <button className="rb rb-half" disabled={busy} onClick={() => decide(0.5)}>½ bodu<small>kláves H</small></button>
              <button className="rb rb-no" disabled={busy} onClick={() => decide(0)}>✗ 0<small>kláves 0</small></button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function SheetModal({ sub, team, evs, onClose, noAi, older }: { sub: Sub; team: Team; evs: Ev[]; onClose: () => void; noAi?: boolean; older?: string[] }) {
  const [url, setUrl] = useState('')
  const [local, setLocal] = useState<Record<string, number>>({})
  useEffect(() => { signedUrl(sub.photo_path).then(setUrl) }, [sub.photo_path])
  const set = async (e: Ev, p: number) => {
    setLocal((l) => ({ ...l, [e.id]: p }))
    const { error } = await supabase.rpc('review_answer', { p_eval_id: e.id, p_points: p })
    if (error) alert('Chyba: ' + error.message)
  }
  const sorted = [...evs].sort((a, b) => a.question_number - b.question_number)
  const total = sorted.reduce((s, e) => s + (local[e.id] ?? e.final_points ?? e.points ?? 0), 0)
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{team.name}</strong><span className="muted small">odovzdané {time(sub.submitted_at)} · spolu {fmtPts(total)} b</span>
          <button className="button button-small button-ghost" onClick={onClose}>Zavrieť</button>
        </div>
        <div className="sheet-body">
          {older && older.length > 0 && <p className="dup-note">↻ Tím odovzdal {older.length + 1}×. Starší hárok ({older.map(time).join(', ')}) bol nahradený, platí tento z {time(sub.submitted_at)}.</p>}
          {url && <a href={url} target="_blank" rel="noreferrer"><img className="sheet-photo" src={url} alt="Hárok" /></a>}
          {noAi && <p className="muted">Kolo bez AI: body za témy zadajte v „Ručné body“.</p>}
          {!noAi && <table className="regs">
            <thead><tr><th>#</th><th>Prečítané / správne</th><th>Body</th></tr></thead>
            <tbody>
              {sorted.map((e) => {
                const cur = local[e.id] ?? e.final_points ?? e.points ?? 0
                return (
                  <tr key={e.id} className={e.needs_review && e.final_points == null && local[e.id] == null ? 'needs-review' : ''}>
                    <td>{e.question_number}</td>
                    <td>{e.ocr_text || <em className="muted">prázdne</em>}<br /><span className="muted small">✔ {e.correct_answer}{e.reasoning ? ` · ${e.reasoning}` : ''}</span></td>
                    <td className="pts">
                      {[1, 0.5, 0].map((p) => (
                        <button key={p} className={`pt ${cur === p ? 'on' : ''}`} onClick={() => set(e, p)}>{fmtPts(p)}</button>
                      ))}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>}
          {!noAi && sorted.length === 0 && <p className="muted">AI tento hárok ešte nevyhodnotila.</p>}
        </div>
      </div>
    </div>
  )
}

// Ručné body za tému – majú vždy prednosť pred AI. Prázdne pole = platí AI.
type RT = { id: string; topic_order: number; max_points: number; categories: { name: string } | null }
const parsePts = (v: string): number | null | 'bad' => {
  const t = v.trim().replace('½', '.5').replace(',', '.').replace(/\s/g, '')
  if (t === '') return null
  const n = Number(t.startsWith('.') ? '0' + t : t)
  return Number.isFinite(n) && n >= 0 && Number.isInteger(n * 2) ? n : 'bad'
}

export function ManualScores({ round, teams, onChanged, hasSheet, onOpenSheet }: { round: Round; teams: Team[]; onChanged: () => void; hasSheet?: (teamId: string) => boolean; onOpenSheet?: (teamId: string) => void }) {
  const [topics, setTopics] = useState<RT[]>([])
  const [current, setCurrent] = useState<Record<string, number>>({})   // `${team}:${topic}` → aktuálne body (ručné alebo AI)
  const [manual, setManual] = useState<Record<string, number>>({})
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [state, setState] = useState<Record<string, '' | 'saving' | 'saved' | 'error'>>({})

  const load = useCallback(async () => {
    const { data: rts } = await supabase.from('round_topics').select('id, topic_order, max_points, categories(name)').eq('round_id', round.id).order('topic_order')
    const list = (rts ?? []) as unknown as RT[]
    setTopics(list)
    const ids = list.map((x) => x.id)
    if (!ids.length) return
    const [ts, ms] = await Promise.all([
      supabase.from('topic_scores').select('team_id, round_topic_id, score').in('round_topic_id', ids),
      supabase.from('manual_topic_scores').select('team_id, round_topic_id, score').in('round_topic_id', ids),
    ])
    const toMap = (rows: { team_id: string; round_topic_id: string; score: number }[] | null) =>
      Object.fromEntries((rows ?? []).map((r) => [`${r.team_id}:${r.round_topic_id}`, Number(r.score)]))
    setCurrent(toMap(ts.data as never)); setManual(toMap(ms.data as never))
  }, [round.id])
  useEffect(() => { load() }, [load])

  async function save(teamId: string, rt: RT) {
    const key = `${teamId}:${rt.id}`
    if (!(key in draft)) return
    const val = parsePts(draft[key])
    if (val === 'bad' || (val !== null && val > rt.max_points)) { setState((s) => ({ ...s, [key]: 'error' })); return }
    if (val === (manual[key] ?? null)) { setDraft((d) => { const n = { ...d }; delete n[key]; return n }); return }
    setState((s) => ({ ...s, [key]: 'saving' }))
    const { error } = await supabase.rpc('set_manual_topic_score', { p_team_id: teamId, p_round_topic_id: rt.id, p_score: val })
    if (error) { setState((s) => ({ ...s, [key]: 'error' })); alert('Uloženie zlyhalo: ' + error.message); return }
    setState((s) => ({ ...s, [key]: 'saved' }))
    setDraft((d) => { const n = { ...d }; delete n[key]; return n })
    await load(); onChanged()
  }

  const sorted = [...teams].sort((a, b) => a.name.localeCompare(b.name, 'sk', { numeric: true }))
  return (
    <article className="card manual-scores">
      <p className="hint">
        Napíšte body za tému (napr. <strong>3</strong>, <strong>3,5</strong> alebo <strong>3½</strong>) a stlačte Enter alebo prejdite ďalej (Tab).
        {round.ai_enabled === false
          ? <strong> Kolo je bez AI: fotku hárku otvoríte tlačidlom 📷 pri tíme.</strong>
          : <><strong> Ručné body majú vždy prednosť pred AI.</strong> Vymazaním poľa sa téma vráti k výsledku AI. Sivé číslo = aktuálny výsledok AI.</>}
      </p>
      <div className="table-wrap">
        <table className="regs">
          <thead><tr><th>Tím</th>{topics.map((t) => <th key={t.id}>{t.topic_order}. {t.categories?.name ?? 'téma'} <span className="muted small">(max {fmtPts(Number(t.max_points))})</span></th>)}<th>Spolu</th></tr></thead>
          <tbody>
            {sorted.map((team) => {
              const total = topics.reduce((a, t) => a + (current[`${team.id}:${t.id}`] ?? 0), 0)
              const hasAny = topics.some((t) => `${team.id}:${t.id}` in current)
              return (
                <tr key={team.id}>
                  <td><strong>{team.name}</strong>{onOpenSheet && hasSheet?.(team.id) && <button className="button button-small button-ghost" style={{ marginLeft: 8 }} onClick={() => onOpenSheet(team.id)} title="Otvoriť fotku hárku">📷</button>}</td>
                  {topics.map((t) => {
                    const key = `${team.id}:${t.id}`
                    const isManual = key in manual
                    const aiVal = !isManual && key in current ? current[key] : null
                    return (
                      <td key={t.id} className={`ms-cell ${isManual ? 'is-manual' : ''} st-${state[key] ?? ''}`}>
                        <input
                          inputMode="decimal"
                          value={draft[key] ?? (isManual ? fmtPts(manual[key]) : '')}
                          placeholder={aiVal != null ? `AI ${fmtPts(aiVal)}` : '–'}
                          onChange={(e) => { const v = e.target.value; setDraft((d) => ({ ...d, [key]: v })); setState((s) => ({ ...s, [key]: '' })) }}
                          onBlur={() => save(team.id, t)}
                          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                        />
                        {isManual && <span className="ms-tag">ručne</span>}
                      </td>
                    )
                  })}
                  <td className="ms-total">{hasAny ? fmtPts(total) : '–'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </article>
  )
}

// ---------------------------------------------------------------- prehodnotenie otázky bez AI
// Odpovede tímov na jednu otázku zoskupené podľa toho, čo napísali (bez ohľadu na veľké písmená, medzery a diakritiku).
// Body pre celú skupinu sa nastavia naraz a databáza prepočíta súčty.

const answerKey = (t: string | null) => (t ?? '').replace(/\(prečiarknuté:[^)]*\)/gi, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

type CA = { question_number: number; correct_answer: string; accept_alternatives: string[] | null }
type RTopic = { id: string; topic_order: number; name: string | null; correct_answers: CA[] }

function RegradeModal({ round, teams, subs, evs, onChanged, onClose }: { round: Round; teams: Team[]; subs: Sub[]; evs: Ev[]; onChanged: () => void; onClose: () => void }) {
  const [qn, setQn] = useState(1)
  const [topics, setTopics] = useState<RTopic[]>([])
  const [busy, setBusy] = useState<string>()
  const [msg, setMsg] = useState<string>()
  const [saveAlt, setSaveAlt] = useState(true)
  useEffect(() => {
    supabase.from('round_topics').select('id, topic_order, name, correct_answers(question_number, correct_answer, accept_alternatives)').eq('round_id', round.id)
      .then(({ data }) => setTopics((data ?? []) as RTopic[]))
  }, [round.id])

  const topic = topics.find((t) => t.topic_order === Math.ceil(qn / 5))
  const ca = topic?.correct_answers.find((a) => a.question_number === qn - (Math.ceil(qn / 5) - 1) * 5)
  const teamOf = useMemo(() => Object.fromEntries(subs.map((s) => [s.id, teams.find((t) => t.id === s.team_id)?.name ?? '?'])), [subs, teams])
  const groups = useMemo(() => {
    const m = new Map<string, { key: string; label: string; labels: Map<string, number>; items: Ev[] }>()
    for (const e of evs.filter((x) => x.question_number === qn)) {
      const key = answerKey(e.ocr_text) || '(prázdne)'
      if (!m.has(key)) m.set(key, { key, label: '', labels: new Map(), items: [] })
      const g = m.get(key)!
      const lbl = (e.ocr_text ?? '').trim() || '(nič nenapísali)'
      g.labels.set(lbl, (g.labels.get(lbl) ?? 0) + 1); g.items.push(e)
    }
    return [...m.values()].map((g) => ({ ...g, label: [...g.labels.entries()].sort((a, b) => b[1] - a[1])[0][0] }))
      .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label, 'sk'))
  }, [evs, qn])

  const pts = (e: Ev) => (e.final_points ?? e.points ?? 0)
  async function apply(g: (typeof groups)[number], p: number) {
    setBusy(g.key + p); setMsg(undefined)
    const { error } = await supabase.rpc('review_answers_bulk', { p_eval_ids: g.items.map((e) => e.id), p_points: p })
    if (!error && p === 1 && saveAlt && topic && ca && g.key !== '(prázdne)') {
      const alts = ca.accept_alternatives ?? []
      if (!alts.some((a) => answerKey(a) === g.key) && answerKey(ca.correct_answer) !== g.key) {
        const next = [...alts, g.label]
        await supabase.from('correct_answers').update({ accept_alternatives: next }).eq('round_topic_id', topic.id).eq('question_number', ca.question_number)
        ca.accept_alternatives = next
      }
    }
    setBusy(undefined)
    setMsg(error ? `Chyba: ${error.message}` : `„${g.label}“ → ${fmtPts(p)} b. pre ${g.items.length} ${g.items.length === 1 ? 'tím' : g.items.length < 5 ? 'tímy' : 'tímov'}. Súčty sa prepočítali.`)
    onChanged()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal regrade" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Prehodnotiť otázku · {roundLabel(round.name)}</h2>
          <button className="button button-small button-ghost" onClick={onClose}>Zavrieť</button>
        </div>
        <div className="qn-pick">
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <button key={n} className={`button button-small ${n === qn ? '' : 'button-ghost'}`} onClick={() => { setQn(n); setMsg(undefined) }}>{n}</button>
          ))}
        </div>
        <p className="regrade-correct">
          {topic?.name && <span className="muted">{topic.name} · </span>}
          Správne: <strong>{ca?.correct_answer || '–'}</strong>
          {!!ca?.accept_alternatives?.length && <span className="muted"> · uznať aj: {ca.accept_alternatives.join(', ')}</span>}
        </p>
        <label className="checkbox-row small"><input type="checkbox" checked={saveAlt} onChange={(e) => setSaveAlt(e.target.checked)} /> pri 1 b. pridať odpoveď aj do „Uznať aj“ (pre ďalšie hárky)</label>
        {msg && <p className={msg.startsWith('Chyba') ? 'alert' : 'success'}>{msg}</p>}
        <div className="regrade-list">
          {groups.map((g) => {
            const cur = [...new Set(g.items.map(pts))]
            return (
              <div key={g.key} className="regrade-row">
                <div className="regrade-text">
                  <strong>{g.label}</strong> <span className="muted small">× {g.items.length}</span>
                  <div className="muted small">{g.items.map((e) => teamOf[e.submission_id]).join(', ')}</div>
                </div>
                <div className="regrade-now small">{cur.length === 1 ? `${fmtPts(cur[0])} b.` : `rôzne (${cur.map((c) => fmtPts(c)).join('/')})`}</div>
                <div className="regrade-btns">
                  {[0, 0.5, 1].map((p) => (
                    <button key={p} className={`button button-small ${cur.length === 1 && cur[0] === p ? '' : 'button-ghost'}`} disabled={!!busy} onClick={() => apply(g, p)}>
                      {busy === g.key + p ? '…' : fmtPts(p)}
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
          {!groups.length && <p className="muted">K tejto otázke zatiaľ nie sú vyhodnotené odpovede.</p>}
        </div>
      </div>
    </div>
  )
}
