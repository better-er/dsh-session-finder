/**
 * Host half of the session finder bundle.
 *
 * Serves one read-only HTTP route that answers substring queries against the
 * session full-text index. The index itself is a derived SQLite database owned
 * by @deepseek-ai/dsh-session-query-sqlite; this package never writes to it.
 *
 * The shipped sidebar search goes through FTS5 `unicode61`, which treats a run
 * of CJK characters as a single token, so Chinese substrings never match. This
 * route bypasses MATCH and compares with `instr`, which is what makes arbitrary
 * Chinese substrings searchable.
 *
 * @module @local/dsh-session-finder
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** DSH home: the environment override first, then the default location. */
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
/** 索引路径候选：环境变量优先，其次新版 tool 库、主库，最后旧版位置。 */
const INDEX_CANDIDATES = [
  process.env.DSH_SESSION_INDEX ?? '',
  join(DSH_HOME, 'storages', 'session-query-tool.sqlite'),
  join(DSH_HOME, 'storages', 'session-query.sqlite'),
  join(DSH_HOME, 'cache', 'session-search.db')
].filter((value) => value !== '')
/** 首次搜索时探定的索引路径。 */
let resolvedIndexPath
/** Projection cache holding each session's latest title. */
const PROJECTION_DIR = join(DSH_HOME, 'storages', 'session_projcache', 'sessions')

/** Excerpt window on each side of a hit, in characters. */
const CONTEXT_CHARS = 60
/** Largest accepted query length; longer input is rejected instead of truncated. */
const MAX_QUERY = 200
/** Largest page this route returns. */
const MAX_LIMIT = 200

/** Latest title per session id, so one request reads each projection once. */
const titleCache = new Map()

/**
 * Read the latest folded title of one session.
 * @param sessionId - logical session id.
 * @returns the stored title, or an empty string when unavailable.
 */
function titleOf(sessionId) {
  if (titleCache.has(sessionId)) return titleCache.get(sessionId)
  let title = ''
  try {
    const parsed = JSON.parse(readFileSync(join(PROJECTION_DIR, `${sessionId}.json`), 'utf8'))
    const value = parsed?.record?.rows?.title?.val
    if (typeof value === 'string') title = value
  } catch {
    // A missing or unreadable projection simply means "untitled".
  }
  titleCache.set(sessionId, title)
  return title
}

/**
 * Pick the first existing index file from the candidate list.
 * @returns absolute path of the index to open.
 */
function resolveIndexPath() {
  if (resolvedIndexPath !== undefined) return resolvedIndexPath
  for (const candidate of INDEX_CANDIDATES) {
    if (existsSync(candidate)) {
      resolvedIndexPath = candidate
      return resolvedIndexPath
    }
  }
  throw new Error('会话索引不存在，检查过：' + INDEX_CANDIDATES.join('、'))
}

/**
 * Build a one-line excerpt around the first hit.
 * @param text - event text.
 * @param query - literal query (already validated).
 * @returns collapsed excerpt with ellipses at the trimmed ends.
 */
function excerptOf(text, query) {
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  const start = at < 0 ? 0 : Math.max(0, at - CONTEXT_CHARS)
  const end = at < 0 ? Math.min(text.length, CONTEXT_CHARS * 2) : Math.min(text.length, at + query.length + CONTEXT_CHARS)
  const body = text.slice(start, end).replace(/\s+/gu, ' ').trim()
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`
}

/**
 * Answer one substring query.
 * @param query - non-empty query text.
 * @param limit - requested page size, already clamped.
 * @returns matching events, newest first.
 */
async function search(query, limit, offset) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(resolveIndexPath(), { readOnly: true })
  try {
    const sessions = new Map()
    for (const row of db.prepare('SELECT id, cwd FROM persisted_sessions').all()) {
      sessions.set(row.id, row.cwd ?? null)
    }
    const total = db.prepare('SELECT COUNT(*) AS n FROM persisted_docs WHERE instr(lower(text), lower(?)) > 0').get(query).n
    const rows = db.prepare(`
      SELECT session_id, seq, type, time, text
      FROM persisted_docs
      WHERE instr(lower(text), lower(?)) > 0
      ORDER BY time DESC
      LIMIT ? OFFSET ?
    `).all(query, limit, offset)
    return {
      total,
      items: rows.map((row) => ({
        sessionId: row.session_id,
        cwd: sessions.get(row.session_id) ?? null,
        title: titleOf(row.session_id),
        seq: row.seq,
        type: row.type,
        time: row.time,
        excerpt: excerptOf(row.text, query)
      }))
    }
  } finally {
    db.close()
  }
}

/**
 * Write one JSON response.
 * @param res - server response.
 * @param status - HTTP status.
 * @param value - JSON-serializable body.
 */
function sendJson(res, status, value) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

/**
 * Mount the read-only search route.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/session-finder/search',
      handler: async (req, res) => {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method-not-allowed' })
          return
        }
        let url
        try {
          url = new URL(String(req.url), 'http://localhost')
        } catch {
          sendJson(res, 400, { error: 'bad-request' })
          return
        }
        const query = (url.searchParams.get('q') ?? '').trim()
        if (query === '') {
          sendJson(res, 200, { query: '', total: 0, items: [] })
          return
        }
        if (query.length > MAX_QUERY) {
          sendJson(res, 400, { error: 'query-too-long' })
          return
        }
        const requested = Number.parseInt(url.searchParams.get('limit') ?? '50', 10)
        const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), MAX_LIMIT) : 50
        const requestedOffset = Number.parseInt(url.searchParams.get('offset') ?? '0', 10)
        const offset = Number.isFinite(requestedOffset) ? Math.max(requestedOffset, 0) : 0
        try {
          const result = await search(query, limit, offset)
          sendJson(res, 200, { query, total: result.total, items: result.items })
        } catch (error) {
          sendJson(res, 503, {
            error: 'index-unavailable',
            message: '会话索引尚未建立：先在界面里搜索一次，或检查 session-search.db 是否存在。'
          })
        }
      }
    }), 'session-finder: GET /session-finder/search')
  })
}
