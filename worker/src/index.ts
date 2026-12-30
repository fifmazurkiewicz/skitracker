// Ski Tracker — backend na Cloudflare Workers + Durable Objects.
//
// GroupDO  — jedna grupa: członkowie, ostatnie pozycje, WebSockety do telefonów, wygasanie (alarm)
// DeviceDO — jedno urządzenie: hash sekretu (anonimowe „konto”) i lista jego grup
// CodesDO  — jeden globalny katalog: 6-znakowy kod → id grupy
// ResortJobsDO — dodawanie ośrodków z aplikacji (resortJobs.ts)
//
// Uwierzytelnianie: telefon sam generuje deviceId + sekret i wysyła „deviceId.sekret”.
// Przy pierwszym użyciu DeviceDO zapamiętuje hash sekretu (trust on first use),
// potem każde żądanie musi mieć ten sam sekret.

import { DurableObject } from 'cloudflare:workers'
import { ResortJobsDO, type NewResort } from './resortJobs'

export { ResortJobsDO }

export interface Env {
  GROUP: DurableObjectNamespace<GroupDO>
  DEVICE: DurableObjectNamespace<DeviceDO>
  CODES: DurableObjectNamespace<CodesDO>
  RESORT_JOBS: DurableObjectNamespace<ResortJobsDO>
  ASSETS: Fetcher
  GITHUB_REPO: string
  /** tylko do testów lokalnych */
  GITHUB_API?: string
  GITHUB_TOKEN?: string
  ADD_RESORT_PASSWORD?: string
}

// ───────────────────────── typy wspólne z frontendem ─────────────────────────

export type Group = { id: string; code: string; name: string; resort_id: string; owner_id: string; expires_at: string }
export type Member = { group_id: string; user_id: string; display_name: string; color: string; role: 'owner' | 'member'; sharing: boolean }
export type Position = {
  group_id: string; user_id: string; lat: number; lon: number
  accuracy: number | null; speed: number | null; heading: number | null; recorded_at: string
}
export type GroupSummary = {
  id: string; name: string; code: string; resort_id: string; expires_at: string
  role: 'owner' | 'member'; member_count: number; active_count: number
}

class ApiError extends Error {
  constructor(public code: string, public status = 400) { super(code) }
}

const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#00a5c8', '#f032e6', '#7a9a01', '#469990', '#9a6324']
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789' // bez 0/O, 1/I/L
const MAX_MEMBERS = 50
const MAX_GROUPS_PER_DEVICE = 20
const ACTIVE_MS = 15 * 60 * 1000
const POS_TTL_MS = 24 * 3600_000 // pozycja bez aktualizacji dłużej niż tyle jest kasowana
const MAX_VALID_DAYS = 182 // aplikacja pozwala na 180; zapas na strefy czasowe

const str = (v: unknown, min: number, max: number, field: string) => {
  if (typeof v !== 'string') throw new ApiError(`bad_${field}`)
  const s = v.trim()
  if (s.length < min || s.length > max) throw new ApiError(`bad_${field}`)
  return s
}
const num = (v: unknown, lo: number, hi: number) =>
  typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null

async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ───────────────────────────────── DeviceDO ─────────────────────────────────

export class DeviceDO extends DurableObject<Env> {
  sql: SqlStorage
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, added INTEGER)')
  }

  verify(hash: string): boolean {
    const row = this.sql.exec<{ v: string }>('SELECT v FROM meta WHERE k = ?', 'hash').toArray()[0]
    if (!row) { this.sql.exec('INSERT INTO meta VALUES (?, ?)', 'hash', hash); return true }
    return row.v === hash
  }

  addGroup(id: string) {
    const n = this.sql.exec<{ n: number }>('SELECT count(*) AS n FROM groups').one().n
    if (n >= MAX_GROUPS_PER_DEVICE) throw new Error('too_many_groups')
    this.sql.exec('INSERT OR IGNORE INTO groups VALUES (?, ?)', id, Date.now())
  }
  removeGroup(id: string) { this.sql.exec('DELETE FROM groups WHERE id = ?', id) }
  listGroups(): string[] {
    return this.sql.exec<{ id: string }>('SELECT id FROM groups ORDER BY added DESC').toArray().map((r) => r.id)
  }
}

// ───────────────────────────────── CodesDO ──────────────────────────────────

export class CodesDO extends DurableObject<Env> {
  sql: SqlStorage
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec('CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, group_id TEXT NOT NULL)')
  }

  private fresh(): string {
    for (;;) {
      const bytes = crypto.getRandomValues(new Uint8Array(6))
      const code = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
      const taken = this.sql.exec('SELECT 1 FROM codes WHERE code = ?', code).toArray().length
      if (!taken) return code
    }
  }
  reserve(groupId: string): string {
    const code = this.fresh()
    this.sql.exec('INSERT INTO codes VALUES (?, ?)', code, groupId)
    return code
  }
  lookup(code: string): string | null {
    return this.sql.exec<{ group_id: string }>('SELECT group_id FROM codes WHERE code = ?', code).toArray()[0]?.group_id ?? null
  }
  release(code: string) { this.sql.exec('DELETE FROM codes WHERE code = ?', code) }
  rotate(groupId: string, oldCode: string): string {
    this.release(oldCode)
    return this.reserve(groupId)
  }
}

// ───────────────────────────────── GroupDO ──────────────────────────────────

type InitArgs = { id: string; code: string; name: string; resortId: string; ownerId: string; ownerName: string; until: number }
export type Action =
  | { type: 'sharing'; value: boolean }
  | { type: 'rename'; name: string }
  | { type: 'rotate' }
  | { type: 'kick'; userId: string }
  | { type: 'leave' }
  | { type: 'end' }
  | { type: 'validity'; until: unknown }

export class GroupDO extends DurableObject<Env> {
  sql: SqlStorage
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.schema()
  }

  private schema() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)')
    this.sql.exec(`CREATE TABLE IF NOT EXISTS members (
      user_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, color TEXT NOT NULL,
      role TEXT NOT NULL, sharing INTEGER NOT NULL DEFAULT 1, joined_at INTEGER NOT NULL)`)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS positions (
      user_id TEXT PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL,
      accuracy REAL, speed REAL, heading REAL, recorded_at TEXT NOT NULL)`)
  }

  // ── odczyt ──
  private group(): Group | null {
    const rows = this.sql.exec<{ k: string; v: string }>('SELECT k, v FROM meta').toArray()
    if (!rows.length) return null
    const m = Object.fromEntries(rows.map((r) => [r.k, r.v]))
    return { id: m.id, code: m.code, name: m.name, resort_id: m.resort_id, owner_id: m.owner_id, expires_at: m.expires_at }
  }
  private alive(): Group | null {
    const g = this.group()
    return g && Date.parse(g.expires_at) > Date.now() ? g : null
  }
  private members(): Member[] {
    const gid = this.group()?.id ?? ''
    return this.sql.exec<{ user_id: string; display_name: string; color: string; role: string; sharing: number }>(
      'SELECT user_id, display_name, color, role, sharing FROM members ORDER BY joined_at',
    ).toArray().map((r) => ({ ...r, group_id: gid, role: r.role as Member['role'], sharing: !!r.sharing }))
  }
  private member(userId: string) {
    return this.members().find((m) => m.user_id === userId) ?? null
  }
  /** Kasuje pozycje starsze niż doba i zdejmuje je z otwartych map. */
  private purgePositions() {
    const cutoff = new Date(Date.now() - POS_TTL_MS).toISOString()
    const old = this.sql.exec<{ user_id: string }>('DELETE FROM positions WHERE recorded_at <= ? RETURNING user_id', cutoff).toArray()
    for (const { user_id } of old) this.broadcast({ type: 'unpos', user_id })
  }
  /** Jeden budzik na dwie sprawy: najstarszą pozycję i koniec grupy — co wypada wcześniej. */
  private async schedule() {
    const g = this.group()
    if (!g) return
    const oldest = this.sql.exec<{ t: string | null }>('SELECT min(recorded_at) AS t FROM positions').one().t
    await this.ctx.storage.setAlarm(Math.min(Date.parse(g.expires_at), oldest ? Date.parse(oldest) + POS_TTL_MS : Infinity))
  }
  private positions(): Position[] {
    this.purgePositions()
    const gid = this.group()?.id ?? ''
    return this.sql.exec<Omit<Position, 'group_id'>>('SELECT * FROM positions').toArray().map((p) => ({ ...p, group_id: gid }))
  }
  private setMeta(k: string, v: string) { this.sql.exec('INSERT OR REPLACE INTO meta VALUES (?, ?)', k, v) }

  // ── rozsyłanie ──
  private broadcast(msg: unknown, exceptUser?: string) {
    const data = JSON.stringify(msg)
    for (const ws of this.ctx.getWebSockets()) {
      if (exceptUser && this.ctx.getTags(ws)[0] === exceptUser) continue
      try { ws.send(data) } catch { /* zamknięte */ }
    }
  }
  private closeUser(userId: string, reason: string) {
    for (const ws of this.ctx.getWebSockets(userId)) {
      try { ws.send(JSON.stringify({ type: reason })); ws.close(4403, reason) } catch { /* */ }
    }
  }

  // ── RPC z Workera ──
  async init(a: InitArgs) {
    if (this.group()) throw new Error('exists')
    const expires = new Date(a.until)
    this.setMeta('id', a.id); this.setMeta('code', a.code); this.setMeta('name', a.name)
    this.setMeta('resort_id', a.resortId); this.setMeta('owner_id', a.ownerId); this.setMeta('expires_at', expires.toISOString())
    this.sql.exec('INSERT INTO members VALUES (?, ?, ?, ?, 1, ?)', a.ownerId, a.ownerName, COLORS[0], 'owner', Date.now())
    await this.ctx.storage.setAlarm(expires.getTime())
  }

  /** „Ola” zajęta przez kogoś innego → „Ola 2”, „Ola 3”… (porównanie bez wielkości liter). */
  private uniqueName(name: string, userId: string): string {
    const taken = new Set(this.members().filter((m) => m.user_id !== userId).map((m) => m.display_name.toLocaleLowerCase('pl')))
    if (!taken.has(name.toLocaleLowerCase('pl'))) return name
    for (let i = 2; ; i++) {
      const candidate = `${name.slice(0, 27)} ${i}`
      if (!taken.has(candidate.toLocaleLowerCase('pl'))) return candidate
    }
  }

  join(userId: string, rawName: string): string {
    const g = this.alive()
    if (!g) throw new Error('invalid_code')
    const name = this.uniqueName(rawName, userId)
    const existing = this.member(userId)
    if (existing) {
      this.sql.exec('UPDATE members SET display_name = ? WHERE user_id = ?', name, userId)
    } else {
      const n = this.members().length
      if (n >= MAX_MEMBERS) throw new Error('group_full')
      this.sql.exec('INSERT INTO members VALUES (?, ?, ?, ?, 1, ?)', userId, name, COLORS[n % COLORS.length], 'member', Date.now())
    }
    this.broadcast({ type: 'members', members: this.members() })
    return g.id
  }

  summary(userId: string): GroupSummary | null {
    const g = this.alive()
    const me = g && this.member(userId)
    if (!g || !me) return null
    const members = this.members()
    const sharing = new Set(members.filter((m) => m.sharing).map((m) => m.user_id))
    const active = this.positions().filter((p) => sharing.has(p.user_id) && Date.now() - Date.parse(p.recorded_at) < ACTIVE_MS).length
    return { id: g.id, name: g.name, code: g.code, resort_id: g.resort_id, expires_at: g.expires_at,
      role: me.role, member_count: members.length, active_count: active }
  }

  async postPosition(userId: string, p: Record<string, unknown>) {
    if (!this.alive()) throw new Error('not_member')
    const me = this.member(userId)
    if (!me) throw new Error('not_member')
    if (!me.sharing) return
    const lat = num(p.lat, -90, 90), lon = num(p.lon, -180, 180)
    if (lat === null || lon === null) throw new Error('bad_position')
    const t = typeof p.recorded_at === 'string' && !Number.isNaN(Date.parse(p.recorded_at))
      ? new Date(Math.min(Date.parse(p.recorded_at), Date.now())).toISOString() : new Date().toISOString()
    if (Date.parse(t) <= Date.now() - POS_TTL_MS) return // zaległa sprzed ponad doby
    const row: Position = {
      group_id: this.group()!.id, user_id: userId, lat, lon,
      accuracy: num(p.accuracy, 0, 100000), speed: num(p.speed, 0, 200), heading: num(p.heading, 0, 360), recorded_at: t,
    }
    this.sql.exec('INSERT OR REPLACE INTO positions VALUES (?, ?, ?, ?, ?, ?, ?)',
      userId, row.lat, row.lon, row.accuracy, row.speed, row.heading, row.recorded_at)
    this.broadcast({ type: 'pos', position: row })
    await this.schedule()
  }

  async action(userId: string, a: Action): Promise<Record<string, unknown>> {
    const g = this.alive()
    const me = g && this.member(userId)
    if (!g || !me) throw new Error('not_member')
    const owner = me.role === 'owner'
    switch (a.type) {
      case 'sharing':
        this.sql.exec('UPDATE members SET sharing = ? WHERE user_id = ?', a.value ? 1 : 0, userId)
        if (!a.value) this.sql.exec('DELETE FROM positions WHERE user_id = ?', userId)
        this.broadcast({ type: 'members', members: this.members() })
        if (!a.value) this.broadcast({ type: 'unpos', user_id: userId })
        return {}
      case 'rename':
        this.sql.exec('UPDATE members SET display_name = ? WHERE user_id = ?', this.uniqueName(str(a.name, 1, 30, 'name'), userId), userId)
        this.broadcast({ type: 'members', members: this.members() })
        return {}
      case 'rotate': {
        if (!owner) throw new Error('not_owner')
        const code = await this.env.CODES.get(this.env.CODES.idFromName('codes')).rotate(g.id, g.code)
        this.setMeta('code', code)
        this.broadcast({ type: 'group', group: this.group() })
        return { code }
      }
      case 'kick': {
        if (!owner) throw new Error('not_owner')
        if (a.userId === userId) throw new Error('bad_user')
        await this.removeMember(a.userId, 'kicked')
        return {}
      }
      case 'validity': {
        if (!owner) throw new Error('not_owner')
        const expires = new Date(validUntil(a.until))
        this.setMeta('expires_at', expires.toISOString())
        await this.schedule() // budzik kasuje grupę — musi iść za datą
        this.broadcast({ type: 'group', group: this.group() })
        return {}
      }
      case 'leave':
        if (owner) throw new Error('owner_cannot_leave') // założyciel kończy grupę
        await this.removeMember(userId, 'left')
        return {}
      case 'end':
        if (!owner) throw new Error('not_owner')
        await this.wipe()
        return {}
    }
    throw new Error('bad_action')
  }

  private async removeMember(userId: string, reason: string) {
    const g = this.group()
    this.sql.exec('DELETE FROM members WHERE user_id = ?', userId)
    this.sql.exec('DELETE FROM positions WHERE user_id = ?', userId)
    this.closeUser(userId, reason)
    this.broadcast({ type: 'members', members: this.members() })
    this.broadcast({ type: 'unpos', user_id: userId })
    if (g) await this.env.DEVICE.get(this.env.DEVICE.idFromName(userId)).removeGroup(g.id)
  }

  /** Koniec grupy: kod wolny, telefony rozłączone, wszystkie dane usunięte. */
  private async wipe() {
    const g = this.group()
    if (g) await this.env.CODES.get(this.env.CODES.idFromName('codes')).release(g.code)
    this.broadcast({ type: 'deleted' })
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(4404, 'deleted') } catch { /* */ } }
    await this.ctx.storage.deleteAlarm()
    await this.ctx.storage.deleteAll()
    this.schema() // obiekt żyje dalej w pamięci — puste tabele zamiast błędów „no such table”
  }

  async alarm() {
    if (!this.alive()) return this.wipe()
    this.purgePositions()
    await this.schedule()
  }

  // ── WebSocket (Worker przekazuje żądanie z nagłówkiem x-user) ──
  async fetch(req: Request): Promise<Response> {
    const userId = req.headers.get('x-user') ?? ''
    const g = this.alive()
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    if (!g || !this.member(userId)) {
      // akceptujemy i od razu zamykamy z kodem — przeglądarka dostaje jasny powód
      server.accept()
      server.send(JSON.stringify({ type: 'deleted' }))
      server.close(4404, 'not_member')
      return new Response(null, { status: 101, webSocket: client })
    }
    this.ctx.acceptWebSocket(server, [userId])
    server.send(JSON.stringify({ type: 'state', group: g, members: this.members(), positions: this.positions() }))
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    const userId = this.ctx.getTags(ws)[0]
    let msg: Record<string, unknown>
    try { msg = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)) } catch { return }
    if (msg.type === 'pos') {
      try { await this.postPosition(userId, msg) } catch (e) {
        if ((e as Error).message === 'not_member') { ws.close(4404, 'not_member') }
      }
    } else if (msg.type === 'ping') {
      ws.send('{"type":"pong"}')
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try { ws.close(code === 1005 ? 1000 : code, 'bye') } catch { /* */ }
  }
}

// ───────────────────────────────── Worker (API) ─────────────────────────────

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } })

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-max-age': '86400',
}

async function auth(env: Env, token: string | null): Promise<string> {
  const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{32,128})$/.exec(token ?? '')
  if (!m) throw new ApiError('unauthorized', 401)
  const [, deviceId, secret] = m
  const ok = await env.DEVICE.get(env.DEVICE.idFromName(deviceId)).verify(await sha256(secret))
  if (!ok) throw new ApiError('unauthorized', 401)
  return deviceId
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try { return (await req.json()) as Record<string, unknown> } catch { throw new ApiError('bad_json') }
}

const slug = (s: string) => s.toLowerCase().replace(/ł/g, 'l').replace(/ß/g, 'ss').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-$/, '')

/** Chwila wygaśnięcia grupy: w przyszłości i nie dalej niż MAX_VALID_DAYS. */
function validUntil(v: unknown): number {
  const at = typeof v === 'string' ? Date.parse(v) : NaN
  if (!(at > Date.now() && at < Date.now() + MAX_VALID_DAYS * 86400_000)) throw new ApiError('bad_until')
  return at
}

/** Sprawdza zgłoszony ośrodek. Te same granice sprawdza potem scripts/add_resort.py. */
function newResort(b: Record<string, unknown>): NewResort {
  const text = (v: unknown, field: string) => {
    const s = str(v, 2, 60, field)
    if (/[\p{C}<>"\\]/u.test(s)) throw new ApiError(`bad_${field}`)
    return s
  }
  const area = text(b.area, 'area')
  const region = text(b.region, 'region')
  const country = str(b.country, 2, 2, 'country').toUpperCase()
  if (!/^[A-Z]{2}$/.test(country)) throw new ApiError('bad_country')
  const box = Array.isArray(b.bbox) && b.bbox.length === 4 ? b.bbox : []
  const [w, s, e, n] = box.map((v, i) => num(v, i % 2 ? -80 : -180, i % 2 ? 80 : 180))
  if (w == null || s == null || e == null || n == null || e <= w || n <= s) throw new ApiError('bad_bbox')
  if (e - w > 0.6 || n - s > 0.4) throw new ApiError('bad_bbox_size')
  const id = slug(area)
  if (id.length < 2) throw new ApiError('bad_area')
  return { id, name: region === area ? area : `${region} – ${area}`, country, region, area, bbox: [w, s, e, n].map((v) => Math.round(v * 1e4) / 1e4) }
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  const path = url.pathname
  const bearer = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? url.searchParams.get('token')
  const userId = await auth(env, bearer)
  const codes = () => env.CODES.get(env.CODES.idFromName('codes'))
  const device = () => env.DEVICE.get(env.DEVICE.idFromName(userId))
  const group = (id: string) => env.GROUP.get(env.GROUP.idFromName(id))

  if (path === '/api/groups' && req.method === 'POST') {
    const b = await body(req)
    const name = str(b.name || 'Wyjazd', 1, 60, 'name')
    const resortId = str(b.resortId, 1, 64, 'resort')
    const ownerName = str(b.displayName, 1, 30, 'display_name')
    // starsza aplikacja (APK) wysyła liczbę dni zamiast daty
    const until = b.until === undefined ? Date.now() + (num(b.days, 1, 30) ?? 7) * 86400_000 : validUntil(b.until)
    const id = crypto.randomUUID()
    const code = await codes().reserve(id)
    await group(id).init({ id, code, name, resortId, ownerId: userId, ownerName, until })
    await device().addGroup(id)
    return json({ id, code })
  }

  if (path === '/api/join' && req.method === 'POST') {
    const b = await body(req)
    const code = str(b.code, 6, 6, 'code').toUpperCase()
    const name = str(b.displayName, 1, 30, 'display_name')
    const gid = await codes().lookup(code)
    if (!gid) throw new ApiError('invalid_code', 404)
    await group(gid).join(userId, name)
    await device().addGroup(gid)
    return json({ id: gid })
  }

  if (path === '/api/my-groups' && req.method === 'GET') {
    const ids = await device().listGroups()
    const out: GroupSummary[] = []
    for (const id of ids) {
      const s = await group(id).summary(userId)
      if (s) out.push(s)
      else await device().removeGroup(id) // grupa wygasła albo nas usunięto
    }
    return json(out)
  }

  if (path === '/api/resorts/jobs') {
    const jobs = env.RESORT_JOBS.get(env.RESORT_JOBS.idFromName('jobs'))
    if (req.method === 'GET') return json(await jobs.list())
    if (req.method === 'POST') {
      const b = await body(req)
      const resort = newResort(b)
      const index = await env.ASSETS.fetch(new Request(new URL('/resorts/index.json', url)))
      if ((await index.json<{ id: string }[]>()).some((r) => r.id === resort.id)) throw new ApiError('resort_exists', 409)
      return json(await jobs.start(resort, str(b.password, 1, 200, 'password'), req.headers.get('cf-connecting-ip') ?? 'local'))
    }
  }

  const m = /^\/api\/groups\/([0-9a-f-]{36})\/(ws|pos|action)$/.exec(path)
  if (m) {
    const [, gid, what] = m
    if (what === 'ws') {
      if (req.headers.get('upgrade') !== 'websocket') throw new ApiError('expected_websocket', 426)
      const fwd = new Request(req.url, { headers: { upgrade: 'websocket', 'x-user': userId } })
      return group(gid).fetch(fwd)
    }
    if (what === 'pos' && req.method === 'POST') {
      await group(gid).postPosition(userId, await body(req))
      return json({ ok: true })
    }
    if (what === 'action' && req.method === 'POST') {
      return json(await group(gid).action(userId, (await body(req)) as Action))
    }
  }
  throw new ApiError('not_found', 404)
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url)
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req)
    try {
      return await api(req, env, url)
    } catch (e) {
      // błędy rzucone w Durable Object docierają jako zwykły Error z tą samą wiadomością
      const code = e instanceof ApiError ? e.code : (e as Error).message
      const known: Record<string, number> = {
        invalid_code: 404, not_member: 403, not_owner: 403, group_full: 409, too_many_groups: 409,
        owner_cannot_leave: 409, unauthorized: 401,
        wrong_password: 403, too_many_attempts: 429, add_daily_limit: 429, add_busy: 409,
        github_error: 502, add_not_configured: 503,
      }
      const status = e instanceof ApiError ? e.status : known[code] ?? (/^bad_/.test(code) ? 400 : 500)
      if (status === 500) console.error(e)
      return json({ error: status === 500 ? 'server_error' : code }, status)
    }
  },
} satisfies ExportedHandler<Env>
