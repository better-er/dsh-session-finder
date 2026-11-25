window.__ModuleLoader__.load({
  id: '@local/dsh-session-finder',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Panel identity shared by the sidebar row and the main-slot page. */
    const PANEL_ID = 'session-finder'
    /** Display label on the sidebar row. */
    const PANEL_LABEL = '会话搜索'
    /** Debounce between a keystroke and the request. */
    const DEBOUNCE_MS = 300
    /** Page size requested from the Host route. */
    const PAGE_LIMIT = 50

    /** Friendly names for the event types worth showing in a search result. */
    const TYPE_LABELS = {
      'user/message': '用户',
      'assistant/message': '助手',
      'tool/call': '工具调用',
      'tool/result': '工具结果'
    }

    const CSS = [
      '.dsf-root{display:flex;flex-direction:column;gap:10px;height:100%;min-height:0;padding:14px 16px;box-sizing:border-box;overflow:hidden}',
      '.dsf-head{display:flex;gap:8px;flex:none}',
      '.dsf-input{flex:1;min-width:0;box-sizing:border-box;padding:8px 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-neutral, #d0d0d0);background:var(--dsw-alias-bg-base, #fff);color:inherit;font:inherit;font-size:13px;outline:none}',
      '.dsf-input:focus{border-color:var(--dsw-alias-border-brand, #4d6bfe)}',
      '.dsf-btn{flex:none;padding:8px 14px;border-radius:8px;border:1px solid var(--dsw-alias-border-neutral, #d0d0d0);background:transparent;color:inherit;font:inherit;font-size:13px;cursor:pointer}',
      '.dsf-btn:hover{background:var(--dsw-alias-bg-layer-1, rgba(0,0,0,.04))}',
      '.dsf-meta{flex:none;font-size:12px;opacity:.6}',
      '.dsf-list{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:10px;padding-right:4px}',
      '.dsf-item{border:1px solid var(--dsw-alias-border-neutral, #e4e4e4);border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px}',
      '.dsf-item-title{font-size:13px;font-weight:600;line-height:1.4}',
      '.dsf-item-sub{font-size:11px;opacity:.55;display:flex;gap:8px;flex-wrap:wrap}',
      '.dsf-excerpt{font-size:12.5px;line-height:1.65;word-break:break-word;white-space:pre-wrap}',
      '.dsf-excerpt mark{background:var(--dsw-alias-bg-brand-weak, #ffe9a8);color:inherit;border-radius:2px;padding:0 1px}',
      '.dsf-empty{font-size:13px;opacity:.55;padding:8px 2px}',
      '.dsf-more{flex:none;align-self:center;margin:4px 0 8px}'
    ].join('')

    /**
     * Split an excerpt into highlighted and plain runs.
     * @param text - excerpt text.
     * @param query - literal query.
     * @returns React children with `<mark>` around every hit.
     */
    function highlight(text, query) {
      if (query === '') return text
      const lowerText = text.toLowerCase()
      const lowerQuery = query.toLowerCase()
      const parts = []
      let from = 0
      let at = lowerText.indexOf(lowerQuery)
      let key = 0
      while (at !== -1) {
        if (at > from) parts.push(text.slice(from, at))
        parts.push(h('mark', { key: `m${key++}` }, text.slice(at, at + query.length)))
        from = at + query.length
        at = lowerText.indexOf(lowerQuery, from)
      }
      if (from < text.length) parts.push(text.slice(from))
      return parts
    }

    /**
     * Render a stored epoch millisecond timestamp.
     * @param time - epoch milliseconds, possibly absent.
     * @returns local date-time text, or an empty string.
     */
    function formatTime(time) {
      if (typeof time !== 'number' || !Number.isFinite(time)) return ''
      const date = new Date(time)
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /** Magnifier mark for the sidebar row. */
    function SessionFinderIcon({ size }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
        focusable: 'false'
      },
        h('circle', { cx: 7, cy: 7, r: 4.4, stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'M10.4 10.4 L14 14', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' })
      )
    }

    /** The panel body: query box plus result list. */
    function SessionFinderPage() {
      const [query, setQuery] = React.useState('')
      const [state, setState] = React.useState({ phase: 'idle', items: [], total: 0, error: '' })
      const requestSeq = React.useRef(0)

      const run = React.useCallback((text, offset = 0) => {
        const trimmed = text.trim()
        const seq = ++requestSeq.current
        if (trimmed === '') {
          setState({ phase: 'idle', items: [], total: 0, error: '' })
          return
        }
        setState((prev) => ({
          phase: 'loading',
          items: offset === 0 ? [] : prev.items,
          total: offset === 0 ? 0 : prev.total,
          error: ''
        }))
        fetch(`/session-finder/search?q=${encodeURIComponent(trimmed)}&limit=${PAGE_LIMIT}&offset=${offset}`)
          .then((response) => response.json())
          .then((payload) => {
            if (seq !== requestSeq.current) return
            if (payload && payload.error) {
              setState({ phase: 'error', items: [], total: 0, error: payload.message || payload.error })
              return
            }
            const page = (payload && payload.items) || []
            setState((prev) => ({
              phase: 'ready',
              items: offset === 0 ? page : prev.items.concat(page),
              total: (payload && payload.total) || page.length,
              error: ''
            }))
          })
          .catch(() => {
            if (seq !== requestSeq.current) return
            setState({ phase: 'error', items: [], total: 0, error: '请求失败：Host 路由不可达' })
          })
      }, [])

      React.useEffect(() => {
        const timer = setTimeout(() => run(query), DEBOUNCE_MS)
        return () => clearTimeout(timer)
      }, [query, run])

      const items = state.items
      return h('div', { className: 'dsf-root' },
        h('style', null, CSS),
        h('div', { className: 'dsf-head' },
          h('input', {
            className: 'dsf-input',
            value: query,
            placeholder: '搜索会话正文，支持任意中文子串',
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') run(query)
            },
            'aria-label': '搜索会话正文'
          }),
          h('button', { className: 'dsf-btn', onClick: () => run(query) }, '搜索')
        ),
        h('div', { className: 'dsf-meta' },
          state.phase === 'loading' ? '搜索中…'
            : state.phase === 'error' ? state.error
              : state.phase === 'ready' ? `共 ${state.total} 条事件，已显示 ${items.length} 条`
                : '输入关键词开始搜索'
        ),
        h('div', { className: 'dsf-list' },
          state.phase === 'ready' && items.length === 0
            ? h('div', { className: 'dsf-empty' }, '没有匹配的事件')
            : items.map((item, index) => h('div', { className: 'dsf-item', key: `${item.sessionId}:${item.seq}:${index}` },
              h('div', { className: 'dsf-item-title' }, item.title || '（未命名会话）'),
              h('div', { className: 'dsf-item-sub' },
                h('span', null, TYPE_LABELS[item.type] || item.type),
                h('span', null, formatTime(item.time)),
                item.cwd ? h('span', null, item.cwd) : null
              ),
              h('div', { className: 'dsf-excerpt' }, highlight(item.excerpt || '', query.trim()))
            )),
          state.phase === 'ready' && items.length < state.total
            ? h('button', {
              className: 'dsf-btn dsf-more',
              onClick: () => run(query, items.length)
            }, `加载更多，还有 ${state.total - items.length} 条`)
            : null
        )
      )
    }

    /**
     * Register the sidebar row and its main panel.
     * @param ctx - Client plugin context.
     */
    function apply(ctx) {
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 15,
        label: PANEL_LABEL
      }, SessionFinderIcon))

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID
      }, SessionFinderPage))
    }

    return {
      inject: ['slots'],
      apply
    }
  }
})
