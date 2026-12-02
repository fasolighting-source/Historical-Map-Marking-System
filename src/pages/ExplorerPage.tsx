import { BookName, BookSelect } from '../components/Notebooks'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import type { HistoricalEvent } from '../models/types'
import { categoryLabel, categoryColor, CATEGORIES, CATEGORY_LABELS } from '../models/types'
import { formatDateRange, toSortValue } from '../services/dateService'
import { INVALID_COORDINATES_MESSAGE, parseCoordinates, updatePrimaryLocation } from '../services/locationService'
import { alignFirstDrawing, isMapDrawing } from '../models/drawings'
import SourceDetails from '../components/EventCard/SourceDetails'
import {
  searchEvents,
  deleteEvent,
  batchDeleteEvents,
  batchUpdateEvents,
  batchAddTags,
} from '../services/eventService'

type Filter =
  | { type: 'all' }
  | { type: 'period'; label: string; min: number; max: number }
  | { type: 'category'; value: string }
  | { type: 'location'; value: string }
  | { type: 'tag'; value: string }

type SortKey = 'start' | 'title' | 'updated'

type BatchOp = 'category' | 'tags' | 'location' | null

const PERIODS: { label: string; min: number; max: number }[] = [
  { label: '公元前', min: -100000, max: 0 },
  { label: '1–500', min: 1, max: 500 },
  { label: '501–1000', min: 501, max: 1000 },
  { label: '1001–1500', min: 1001, max: 1500 },
  { label: '1501–1800', min: 1501, max: 1800 },
  { label: '1801–现在', min: 1801, max: 100000 },
]

interface ExplorerPageProps {
  events: HistoricalEvent[]
  query: string
  initialId: string | null
  onEdit: (ev: HistoricalEvent) => void
}

export default function ExplorerPage({ events, onEdit, query, initialId }: ExplorerPageProps) {
  const [filter, setFilter] = useState<Filter>({ type: 'all' })
  const [sortKey, setSortKey] = useState<SortKey>('start')
  const [selectedId, setSelectedId] = useState<string | null>(initialId)

  // 批量选择状态
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [moveTarget, setMoveTarget] = useState('')
  const [batchOp, setBatchOp] = useState<BatchOp>(null)
  const [batchCategory, setBatchCategory] = useState('politics')
  const [batchTagsText, setBatchTagsText] = useState('')
  const [batchLocName, setBatchLocName] = useState('')
  const [batchLocLat, setBatchLocLat] = useState('')
  const [batchLocLng, setBatchLocLng] = useState('')

  const categories = useMemo(
    () => [...new Set(events.map((e) => e.category).filter(Boolean))] as string[],
    [events],
  )
  const locations = useMemo(
    () => [...new Set(events.flatMap((e) => e.locations.map((l) => l.name)).filter(Boolean))],
    [events],
  )
  const tags = useMemo(() => {
    const count = new Map<string, number>()
    for (const e of events) for (const t of e.tags) count.set(t, (count.get(t) ?? 0) + 1)
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t)
  }, [events])

  useEffect(() => {
    if (filter.type === 'tag' && !tags.includes(filter.value)) setFilter({ type: 'all' })
    setSelection(previous => {
      const next = new Set([...previous].filter(id => events.some(event => event.id === id)))
      return next.size === previous.size ? previous : next
    })
    if (selectedId && !events.some(event => event.id === selectedId)) setSelectedId(null)
  }, [events, tags, filter, selectedId])

  const visible = useMemo(() => {
    let list = searchEvents(events, query)
    list = applyFilter(list, filter)
    list = [...list].sort((a, b) => {
      if (sortKey === 'start') return toSortValue(a.startDate) - toSortValue(b.startDate)
      if (sortKey === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
    })
    return list
  }, [events, query, filter, sortKey])

  const selected = events.find((e) => e.id === selectedId)
  const allSelected = visible.length > 0 && visible.every((e) => selection.has(e.id))

  async function handleDelete(ev: HistoricalEvent) {
    if (confirm(`确定删除「${ev.title}」吗？此操作不可恢复。`)) {
      await deleteEvent(ev.id)
      if (selectedId === ev.id) setSelectedId(null)
      setSelection((prev) => {
        const next = new Set(prev)
        next.delete(ev.id)
        return next
      })
    }
  }

  // ---------- 批量选择 ----------
  function toggleSelect(id: string) {
    setSelection((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAll() {
    setSelection((prev) => {
      const next = new Set(prev)
      if (allSelected) {
        visible.forEach((e) => next.delete(e.id))
      } else {
        visible.forEach((e) => next.add(e.id))
      }
      return next
    })
  }

  function clearSelection() {
    setSelection(new Set())
  }

  // ---------- 批量操作 ----------
  async function handleBatchDelete() {
    const ids = [...selection]
    if (ids.length === 0) return
    if (confirm(`确定删除选中的 ${ids.length} 个事件吗？此操作不可恢复。`)) {
      await batchDeleteEvents(ids)
      clearSelection()
    }
  }

  async function handleBatchCategory() {
    await batchUpdateEvents([...selection], { category: batchCategory })
    clearSelection()
    setBatchOp(null)
  }

  async function handleBatchTags() {
    const tagList = batchTagsText
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (tagList.length === 0) {
      alert('请输入至少一个标签')
      return
    }
    await batchAddTags([...selection], tagList)
    clearSelection()
    setBatchOp(null)
    setBatchTagsText('')
  }

  async function handleBatchLocation() {
    const coordinates = parseCoordinates(batchLocLat, batchLocLng)
    if (!coordinates) {
      alert(INVALID_COORDINATES_MESSAGE)
      return
    }
    if (!batchLocName.trim()) { alert('请填写地点名称'); return }
    const primary = { name: batchLocName.trim(), ...coordinates }
    try {
      await batchUpdateEvents([...selection], (event) => {
        const drawings = alignFirstDrawing(event.drawings, primary)
        if (drawings?.some((drawing) => !isMapDrawing(drawing))) throw new Error('新地点与「' + event.title + '」图形的其他点重合')
        return { locations: updatePrimaryLocation(event.locations, primary), ...(drawings && { drawings }) }
      })
    } catch (error) { alert((error as Error).message); return }
    clearSelection()
    setBatchOp(null)
  }

  return (
    <div className={'explorer' + (selected ? ' has-selection' : '')}>
      <div className="explorer-sidebar">
        <div className="nav-tree">
          <NavItem
            label="全部事件"
            count={events.length}
            active={filter.type === 'all'}
            onClick={() => setFilter({ type: 'all' })}
          />

          <div className="nav-group">时间</div>
          {PERIODS.map((p) => (
            <NavItem
              key={p.label}
              label={p.label}
              active={filter.type === 'period' && filter.label === p.label}
              onClick={() => setFilter({ type: 'period', ...p })}
            />
          ))}

          <div className="nav-group">分类</div>
          {CATEGORIES.filter((c) => categories.includes(c)).map((c) => (
            <NavItem
              key={c}
              label={CATEGORY_LABELS[c]}
              dot={categoryColor(c)}
              active={filter.type === 'category' && filter.value === c}
              onClick={() => setFilter({ type: 'category', value: c })}
            />
          ))}

          {locations.length > 0 && (
            <>
              <div className="nav-group">地点</div>
              {locations.map((l) => (
                <NavItem
                  key={l}
                  label={l}
                  active={filter.type === 'location' && filter.value === l}
                  onClick={() => setFilter({ type: 'location', value: l })}
                />
              ))}
            </>
          )}

          {tags.length > 0 && (
            <>
              <div className="nav-group">标签</div>
              {tags.slice(0, 30).map((t) => (
                <NavItem
                  key={t}
                  label={`# ${t}`}
                  active={filter.type === 'tag' && filter.value === t}
                  onClick={() => setFilter({ type: 'tag', value: t })}
                />
              ))}
            </>
          )}
        </div>
      </div>

      <div className="explorer-list">
        <div className="explorer-list-head">
          <label className="select-all">
            <input type="checkbox" checked={allSelected} onChange={toggleSelectAll} />
            全选
          </label>
          <span>共 {visible.length} 条</span>
          <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
            <option value="start">按时间排序</option>
            <option value="title">按名称排序</option>
            <option value="updated">按更新时间</option>
          </select>
        </div>

        {selection.size > 0 && (
          <div className="batch-bar">
            <span className="batch-count">已选 {selection.size} 项</span>
            <button className="batch-link" onClick={toggleSelectAll}>
              全选本页
            </button>
            <button className="batch-link" onClick={clearSelection}>
              取消选择
            </button>
            <span className="batch-spacer" />
            <BookSelect value={moveTarget} onChange={setMoveTarget} label="移入记事本" />
            <button className="btn btn-ghost btn-sm" disabled={!moveTarget} onClick={async () => {
              await batchUpdateEvents([...selection], { notebookId: moveTarget })
              clearSelection(); setMoveTarget('')
            }}>移动所选事件</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setBatchOp('category')}>
              批量改分类
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setBatchOp('tags')}>
              批量加标签
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => setBatchOp('location')}>
              批量改地点
            </button>
            <button className="btn btn-danger btn-sm" onClick={handleBatchDelete}>
              批量删除
            </button>
          </div>
        )}

        <div className="explorer-items">
          {visible.length === 0 && <div className="empty">暂无匹配的事件</div>}
          {visible.map((ev) => (
            <div
              key={ev.id}
              className={'event-row' + (selectedId === ev.id ? ' active' : '')}
              onClick={() => setSelectedId(ev.id)}
            >
              <input
                type="checkbox"
                checked={selection.has(ev.id)}
                onClick={(e) => e.stopPropagation()}
                onChange={() => toggleSelect(ev.id)}
              />
              <span className="cat-dot" style={{ background: categoryColor(ev.category) }} />
              <span className="event-row-title">{ev.title}</span><BookName id={ev.notebookId}/>
              <span className="event-row-time">{formatDateRange(ev.startDate, ev.endDate)}</span>
              <span className="event-row-loc">{ev.locations[0]?.name ?? ''}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="explorer-detail">
        {selected ? (
          <div className="explorer-detail-inner">
            <button className="btn btn-ghost btn-sm explorer-back" onClick={() => setSelectedId(null)}>
              返回事件列表
            </button>
            <div className="explorer-detail-head">
              <div>
                <h3>{selected.title}</h3><BookName id={selected.notebookId}/>
                {!!selected.aliases?.length && <p className="detail-aliases">{selected.aliases.join(' · ')}</p>}
              </div>
              <div className="explorer-detail-actions">
                {selected.locations.length > 0 && (
                  <Link className="btn btn-ghost btn-sm" to={`/?${new URLSearchParams({ event: selected.id })}`}>地图定位</Link>
                )}
                <button className="btn btn-primary btn-sm" onClick={() => onEdit(selected)}>
                  编辑
                </button>
                <button className="btn btn-danger btn-sm" onClick={() => handleDelete(selected)}>
                  删除
                </button>
              </div>
            </div>
            <div className="detail-section">
              <div className="detail-row">
                <span className="detail-label">时间</span>
                <span>{formatDateRange(selected.startDate, selected.endDate)}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">地点</span>
                <span>{selected.locations[0]?.name || '待补录'}</span>
              </div>
              <div className="detail-row">
                <span className="detail-label">分类</span>
                <span>{categoryLabel(selected.category)}</span>
              </div>
              {selected.tags.length > 0 && (
                <div className="detail-row">
                  <span className="detail-label">标签</span>
                  <span>
                    {selected.tags.map((t) => (
                      <span className="tag" key={t}>
                        {t}
                      </span>
                    ))}
                  </span>
                </div>
              )}
            </div>
            {selected.summary && (
              <div className="detail-section">
                <h4>摘要</h4>
                <p>{selected.summary}</p>
              </div>
            )}
            {selected.description && (
              <div className="detail-section">
                <h4>详细介绍</h4>
                <p style={{ whiteSpace: 'pre-wrap' }}>{selected.description}</p>
              </div>
            )}
            <SourceDetails sources={selected.sources} />
            {selected.notes && (
              <div className="detail-section">
                <h4>个人笔记</h4>
                <p style={{ whiteSpace: 'pre-wrap' }}>{selected.notes}</p>
              </div>
            )}
          </div>
        ) : (
          <div className="empty">从左侧选择一个事件查看详情</div>
        )}
      </div>

      {batchOp && (
        <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && setBatchOp(null)}>
          <div className="modal batch-modal">
            <div className="modal-header">
              <h3>
                {batchOp === 'category' && '批量修改分类'}
                {batchOp === 'tags' && '批量添加标签'}
                {batchOp === 'location' && '批量修改地点'}
              </h3>
              <button className="close-btn" onClick={() => setBatchOp(null)}>
                ×
              </button>
            </div>
            <div className="modal-body">
              <p className="batch-hint">
                {batchOp === 'location'
                  ? `将修改选中的 ${selection.size} 个事件的主要地点`
                  : `将对选中的 ${selection.size} 个事件执行此操作`}
              </p>
              {batchOp === 'category' && (
                <div className="field">
                  <label>目标分类</label>
                  <select value={batchCategory} onChange={(e) => setBatchCategory(e.target.value)}>
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {CATEGORY_LABELS[c]}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {batchOp === 'tags' && (
                <div className="field">
                  <label>要添加的标签（逗号分隔）</label>
                  <input
                    value={batchTagsText}
                    onChange={(e) => setBatchTagsText(e.target.value)}
                    placeholder="例如：一战, 欧洲, 1914"
                  />
                </div>
              )}
              {batchOp === 'location' && (
                <div className="form-grid">
                  <div className="field full">
                    <label>地点名称</label>
                    <input
                      value={batchLocName}
                      onChange={(e) => setBatchLocName(e.target.value)}
                      placeholder="例如：法国巴黎"
                    />
                  </div>
                  <div className="field">
                    <label>纬度</label>
                    <input
                      value={batchLocLat}
                      onChange={(e) => setBatchLocLat(e.target.value)}
                      placeholder="48.8566"
                    />
                  </div>
                  <div className="field">
                    <label>经度</label>
                    <input
                      value={batchLocLng}
                      onChange={(e) => setBatchLocLng(e.target.value)}
                      placeholder="2.3522"
                    />
                  </div>
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setBatchOp(null)}>
                取消
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  if (batchOp === 'category') handleBatchCategory()
                  else if (batchOp === 'tags') handleBatchTags()
                  else if (batchOp === 'location') handleBatchLocation()
                }}
              >
                应用
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function applyFilter(list: HistoricalEvent[], filter: Filter): HistoricalEvent[] {
  switch (filter.type) {
    case 'all':
      return list
    case 'period':
      return list.filter((e) => {
        const y = e.startDate.year
        return y >= filter.min && y <= filter.max
      })
    case 'category':
      return list.filter((e) => e.category === filter.value)
    case 'location':
      return list.filter((e) => e.locations.some((l) => l.name === filter.value))
    case 'tag':
      return list.filter((e) => e.tags.includes(filter.value))
    default:
      return list
  }
}

function NavItem({
  label,
  count,
  dot,
  active,
  onClick,
}: {
  label: string
  count?: number
  dot?: string
  active?: boolean
  onClick: () => void
}) {
  return (
    <button className={'nav-item' + (active ? ' active' : '')} onClick={onClick}>
      {dot && <span className="cat-dot" style={{ background: dot }} />}
      <span className="nav-item-label">{label}</span>
      {count != null && <span className="nav-item-count">{count}</span>}
    </button>
  )
}
