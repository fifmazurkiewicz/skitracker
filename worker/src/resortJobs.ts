// Dodawanie ośrodków z aplikacji: hasło, limity i uruchamianie workflow „Dodaj ośrodek” na GitHubie.
//
// Sekrety Workera (npx wrangler secret put …):
//   ADD_RESORT_PASSWORD — hasło wpisywane w aplikacji
//   GITHUB_TOKEN        — fine-grained, tylko to repo, uprawnienie Actions: Read and write

import { DurableObject } from 'cloudflare:workers'
import type { Env } from './index'

const DAY = 24 * 3600_000
const HOUR = 3600_000
const PER_DAY = 5
const BAD_PER_HOUR = 10
const STUCK_MS = 60 * 60_000 // dłużej zadanie nie trwa — nie blokuj kolejnych
const POLL_MS = 8000
const WORKFLOW = 'add-resort.yml'

export type NewResort = { id: string; name: string; country: string; region: string; area: string; bbox: number[] }
export type ResortJob = {
  job: string; resort_id: string; area: string
  status: 'running' | 'built' | 'failed'
  /** krok, na którym zadanie się zatrzymało */
  failed_step: string | null
  created: number
}
type Row = ResortJob & { polled: number }

async function digest(s: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
}

export class ResortJobsDO extends DurableObject<Env> {
  sql: SqlStorage
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS jobs (job TEXT PRIMARY KEY, resort_id TEXT, area TEXT, status TEXT,
      failed_step TEXT, created INTEGER, polled INTEGER)`)
    this.sql.exec('CREATE TABLE IF NOT EXISTS bad (ip TEXT, at INTEGER)')
  }

  private async github(path: string, body?: unknown): Promise<Response> {
    return fetch(`${this.env.GITHUB_API ?? 'https://api.github.com'}/repos/${this.env.GITHUB_REPO}/actions/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: `Bearer ${this.env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28', 'user-agent': 'ski-tracker', 'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    })
  }

  private async checkPassword(password: string, ip: string) {
    const now = Date.now()
    this.sql.exec('DELETE FROM bad WHERE at < ?', now - HOUR)
    const n = this.sql.exec<{ n: number }>('SELECT count(*) AS n FROM bad WHERE ip = ?', ip).one().n
    if (n >= BAD_PER_HOUR) throw new Error('too_many_attempts')
    const [a, b] = await Promise.all([digest(password), digest(this.env.ADD_RESORT_PASSWORD!)])
    if (!crypto.subtle.timingSafeEqual(a, b)) {
      this.sql.exec('INSERT INTO bad VALUES (?, ?)', ip, now)
      throw new Error('wrong_password')
    }
  }

  async start(resort: NewResort, password: string, ip: string): Promise<ResortJob> {
    if (!this.env.ADD_RESORT_PASSWORD || !this.env.GITHUB_TOKEN) throw new Error('add_not_configured')
    await this.checkPassword(password, ip)
    await this.refresh()
    const now = Date.now()
    if (this.rows().some((r) => r.status === 'running')) throw new Error('add_busy')
    const today = this.sql.exec<{ n: number }>('SELECT count(*) AS n FROM jobs WHERE created > ?', now - DAY).one().n
    if (today >= PER_DAY) throw new Error('add_daily_limit')

    const job = crypto.randomUUID().slice(0, 8)
    // zapis przed wysłaniem: drugie kliknięcie w tym samym momencie zobaczy „running”
    this.sql.exec('INSERT INTO jobs VALUES (?, ?, ?, ?, NULL, ?, 0)', job, resort.id, resort.area, 'running', now)
    let ok = false
    try {
      const r = await this.github(`workflows/${WORKFLOW}/dispatches`, { ref: 'main', inputs: { job, resort: JSON.stringify(resort) } })
      ok = r.ok
      if (!ok) console.error('GitHub', r.status, (await r.text()).slice(0, 300))
    } catch (e) { console.error(e) }
    if (!ok) {
      this.sql.exec('DELETE FROM jobs WHERE job = ?', job)
      throw new Error('github_error')
    }
    return this.public(this.rows().find((r) => r.job === job)!)
  }

  private rows(): Row[] {
    return this.sql.exec<Row>('SELECT * FROM jobs ORDER BY created DESC LIMIT 10').toArray()
  }
  private public({ polled: _, ...job }: Row): ResortJob { return job }
  private finish(job: string, status: ResortJob['status'], step: string | null) {
    this.sql.exec('UPDATE jobs SET status = ?, failed_step = ? WHERE job = ?', status, step, job)
  }

  /** Dopytuje GitHuba o trwające zadania (najwyżej co kilka sekund, niezależnie od liczby telefonów). */
  private async refresh() {
    const now = Date.now()
    for (const r of this.rows().filter((x) => x.status === 'running' && now - x.polled > POLL_MS)) {
      this.sql.exec('UPDATE jobs SET polled = ? WHERE job = ?', now, r.job)
      try {
        const res = await this.github(`workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=20`)
        if (!res.ok) throw new Error(`GitHub ${res.status}`)
        const { workflow_runs: runs } = await res.json<{ workflow_runs: { id: number; display_title: string; status: string; conclusion: string | null }[] }>()
        const run = runs.find((x) => x.display_title.includes(r.job)) // run-name zawiera numer zadania
        if (run?.status === 'completed') {
          if (run.conclusion === 'success') this.finish(r.job, 'built', null)
          else {
            const jr = await this.github(`runs/${run.id}/jobs`)
            const steps = jr.ok ? (await jr.json<{ jobs: { steps?: { name: string; conclusion: string | null }[] }[] }>()).jobs.flatMap((j) => j.steps ?? []) : []
            this.finish(r.job, 'failed', steps.find((s) => s.conclusion === 'failure')?.name ?? null)
          }
          continue
        }
      } catch (e) { console.error(e) }
      if (now - r.created > STUCK_MS) this.finish(r.job, 'failed', null)
    }
  }

  async list(): Promise<ResortJob[]> {
    await this.refresh()
    const since = Date.now() - DAY
    return this.rows().filter((r) => r.created > since).map((r) => this.public(r))
  }
}
