import { BookName } from './Notebooks'
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { HistoricalEvent } from '../models/types'
import { searchEvents } from '../services/eventService'
import { formatDateRange } from '../services/dateService'

export default function GlobalSearch({ events, initialQuery, disabled }: {
  events: HistoricalEvent[]
  initialQuery: string
  disabled: boolean
}) {
  const navigate = useNavigate()
  const [query, setQuery] = useState(initialQuery)
  const [open, setOpen] = useState(false)
  const term = query.trim()
  const matches = useMemo(() => term ? searchEvents(events, term) : [], [events, term])

  function show(id?: string) {
    const params = new URLSearchParams()
    if (term) params.set('q', term)
    if (id) params.set('event', id)
    setOpen(false)
    navigate({ pathname: '/explorer', search: params.toString() })
  }

  return <div className="global-search-bar">
    <form role="search" aria-label="全局事件搜索" className="global-search" onSubmit={(e) => { e.preventDefault(); show() }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}>
      <input type="search" aria-label="全局搜索" placeholder="搜索事件、地点、标签或来源…"
        value={query} disabled={disabled} onFocus={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true) }} />
      <button type="submit" className="btn btn-ghost btn-sm" disabled={disabled}>搜索</button>
      {open && term && <div className="global-results">
        <span role="status">{matches.length ? '找到 ' + matches.length + ' 条事件' : '没有匹配的事件'}</span>
        {matches.slice(0, 8).map((event) => <button type="button" key={event.id} onClick={() => show(event.id)}>
          <strong>{event.title}</strong><BookName id={event.notebookId}/><span>{formatDateRange(event.startDate, event.endDate)} · {event.locations[0]?.name || '地点待补录'}</span>
        </button>)}
        {matches.length > 0 && <button type="submit">查看全部结果（{matches.length}）</button>}
      </div>}
    </form>
  </div>
}
