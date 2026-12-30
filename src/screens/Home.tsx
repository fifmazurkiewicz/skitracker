import { useEffect, useState } from 'react'
import { api, errorText } from '../lib/api'
import { storage } from '../lib/storage'
import { loadResortIndex } from '../lib/resorts'
import { isNative } from '../lib/platform'
import InviteCard from '../components/InviteCard'
import RiderPicker from '../components/RiderPicker'
import ValidityPicker from '../components/ValidityPicker'
import { untilOf, type Validity } from '../lib/validity'
import { usePullToRefresh } from '../hooks/usePullToRefresh'
import MyGroups, { useMyGroups } from '../components/MyGroups'
import type { ResortMeta } from '../types'

const LS_NAME = 'skitracker.name'

type Tab = 'join' | 'create'

export default function Home({ onOpen }: { onOpen: (groupId: string) => void }) {
  const joinParam = (new URLSearchParams(location.search).get('join') ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)
  const [tab, setTab] = useState<Tab>('join')
  const [name, setName] = useState(() => storage.get(LS_NAME) ?? '')
  const [code, setCode] = useState(joinParam)
  const [groupName, setGroupName] = useState('')
  const [validity, setValidity] = useState<Validity>({ days: 7 })
  const [resorts, setResorts] = useState<ResortMeta[]>([])
  const [resortId, setResortId] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [nameErr, setNameErr] = useState(false)
  const [created, setCreated] = useState<{ id: string; code: string; name: string } | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const { groups: myGroups, reload: reloadGroups } = useMyGroups()
  const { pull, ready } = usePullToRefresh()
  const spinner = pull > 0 && (
    <div className={`pull ${ready ? 'ready' : ''}`} style={{ transform: `translate(-50%, ${pull}px)` }} aria-hidden="true">↻</div>
  )

  /** Dotknięcie „Ski Tracker”: z powrotem na stronę główną z listą grup. */
  function goHome() {
    history.replaceState(null, '', location.pathname)
    setCreated(null); setTab('join'); setCode(''); setGroupName(''); setErr(null)
    reloadGroups()
    scrollTo(0, 0)
  }

  const groupList = myGroups && myGroups.length > 0 && <MyGroups groups={myGroups} resorts={resorts} onOpen={onOpen} />

  useEffect(() => {
    loadResortIndex().then((r) => { setResorts(r); if (r[0]) setResortId(r[0].id) }).catch(() => setResorts([]))
  }, [])

  async function run(fn: () => Promise<void>) {
    if (!name.trim()) { setNameErr(true); return }
    storage.set(LS_NAME, name.trim())
    setBusy(true); setErr(null)
    try {
      await fn()
      history.replaceState(null, '', location.pathname) // usuń ?join= z adresu
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const join = () => run(async () => {
    if (code.length !== 6) throw new Error('Kod ma 6 znaków')
    const r = await api<{ id: string }>('/api/join', { code, displayName: name.trim() })
    onOpen(r.id)
  })

  const create = () => run(async () => {
    const title = groupName.trim() || 'Wyjazd'
    const row = await api<{ id: string; code: string }>('/api/groups', {
      name: title, resortId, displayName: name.trim(), until: untilOf(validity),
    })
    setCreated({ ...row, name: title })
  })

  if (created) {
    return (
      <div className="home">
        {spinner}
        <Hero compact onHome={goHome} />
        <div className="home-body">
          <section className="card center-text">
            <h2>Grupa „{created.name}” gotowa</h2>
            <p className="muted">Wyślij ekipie zaproszenie. Wystarczy, że każdy wpisze imię.</p>
            <InviteCard code={created.code} groupName={created.name} onMessage={(t) => { setToast(t); setTimeout(() => setToast(null), 2500) }} />
          </section>
          <button className="wide big" onClick={() => onOpen(created.id)}>Pokaż mapę →</button>
        </div>
        {toast && <div className="toast">{toast}</div>}
      </div>
    )
  }

  return (
    <div className="home">
      {spinner}
      <Hero onHome={goHome} />
      <div className="home-body">
        {groupList && !joinParam && (
          <>
            {groupList}
            <p className="section-label">Albo dołącz do innej ekipy lub załóż nową</p>
          </>
        )}
        <section className="card">
          <label className="field">
            <span>Twoje imię</span>
            <input
              value={name} maxLength={30} placeholder="Filip" autoComplete="given-name"
              aria-invalid={nameErr}
              onChange={(e) => { setName(e.target.value); setNameErr(false) }}
            />
            {nameErr && <small className="error">Wpisz imię, po nim ekipa pozna Cię na mapie</small>}
          </label>
          <div className="field">
            <span>Kim jedziesz w podglądzie trasy?</span>
            <RiderPicker />
          </div>
        </section>

        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'join'} className={tab === 'join' ? 'on' : ''} onClick={() => { setTab('join'); setErr(null) }}>Mam kod</button>
          <button role="tab" aria-selected={tab === 'create'} className={tab === 'create' ? 'on' : ''} onClick={() => { setTab('create'); setErr(null) }}>Nowa grupa</button>
        </div>

        {tab === 'join' ? (
          <section className="card">
            {joinParam && <p className="pill-note">Masz zaproszenie, kod już wpisany</p>}
            <label className="field">
              <span>Kod grupy</span>
              <div className="code-boxes" onClick={() => document.getElementById('code')?.focus()}>
                {Array.from({ length: 6 }, (_, i) => (
                  <span key={i} className={i === code.length ? 'cur' : ''}>{code[i] ?? ''}</span>
                ))}
                <input
                  id="code" value={code} maxLength={6} inputMode="text" autoCapitalize="characters"
                  autoComplete="off" autoCorrect="off" spellCheck={false} aria-label="Kod grupy, 6 znaków"
                  onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)); setErr(null) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') join() }}
                />
              </div>
            </label>
            <button className="primary wide big" disabled={busy} onClick={join}>{busy ? 'Dołączam…' : 'Dołącz do grupy'}</button>
          </section>
        ) : (
          <section className="card">
            <label className="field">
              <span>Nazwa wyjazdu</span>
              <input value={groupName} maxLength={60} onChange={(e) => setGroupName(e.target.value)} placeholder="Flachau 2027" />
            </label>
            <label className="field">
              <span>Ośrodek</span>
              <select value={resortId} onChange={(e) => setResortId(e.target.value)}>
                {resorts.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}{r.version ? '' : ' (trasy wkrótce)'}</option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>Jak długo ma działać grupa?</span>
              <ValidityPicker value={validity} onChange={setValidity} />
              <small className="muted">Potem grupa znika razem z pozycjami.</small>
            </div>
            <button className="primary wide big" disabled={busy || !resortId || !untilOf(validity)} onClick={create}>{busy ? 'Zakładam…' : 'Załóż grupę'}</button>
          </section>
        )}

        {err && <p className="error" role="alert">{err}</p>}

        {/* przy zaproszeniu najpierw formularz, ale własne grupy nadal są pod ręką */}
        {joinParam && groupList}

        <p className="hint">
          {isNative
            ? 'Po dołączeniu zezwól na lokalizację „Zawsze” i na powiadomienia — wtedy pozycja wysyła się też przy zablokowanym ekranie.'
            : 'iPhone: w Safari Udostępnij → „Do ekranu początkowego”. Pozycja wysyła się, gdy aplikacja jest otwarta.'}
        </p>
      </div>
    </div>
  )
}

function Hero({ compact = false, onHome }: { compact?: boolean; onHome: () => void }) {
  return (
    <header className={`hero ${compact ? 'compact' : ''}`}>
      <svg className="hero-art" viewBox="0 0 400 140" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <path d="M0 140 L0 92 L48 58 L80 78 L132 26 L170 62 L198 44 L252 96 L290 52 L330 82 L362 60 L400 86 L400 140 Z" fill="#dfe9f7" />
        <path d="M132 26 L150 44 L140 42 L128 52 L118 40 Z M290 52 L304 66 L294 64 L284 72 L278 62 Z" fill="#ffffff" />
        <path className="hero-ground" d="M0 140 L0 112 L70 96 L150 116 L230 98 L310 118 L400 104 L400 140 Z" />
        <path d="M150 116 C170 96 180 70 198 44" stroke="#d42a2a" strokeWidth="3" fill="none" strokeLinecap="round" />
        <path d="M230 98 C214 86 206 66 198 44" stroke="#2266e0" strokeWidth="3" fill="none" strokeLinecap="round" />
        <circle cx="176" cy="88" r="6" fill="#3cb44b" stroke="#fff" strokeWidth="2.5" />
        <circle cx="214" cy="80" r="6" fill="#f2c12e" stroke="#fff" strokeWidth="2.5" />
      </svg>
      <div className="hero-text">
        <h1><button className="hero-home" onClick={onHome}>Ski Tracker</button></h1>
        {!compact && <p>Cała ekipa na jednej mapie stoku</p>}
      </div>
    </header>
  )
}
