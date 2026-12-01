import { BookSelect, useOwner } from '../Notebooks'
import { useState } from 'react'
import type { CalendarDay, HistoricalEvent, MapDrawing, Source } from '../../models/types'
import { CATEGORIES, CATEGORY_LABELS } from '../../models/types'
import { alignFirstDrawing, DEFAULT_INK, DRAWING_TOOLS, isMapDrawing, type PickDrawing } from '../../models/drawings'
import { isDateRangeOrdered } from '../../services/dateService'
import DateEditor, { draftFromDate, parseDateDraft, type DateDraft } from './DateEditor'
import { createId, saveEvent } from '../../services/eventService'
import { INVALID_COORDINATES_MESSAGE, parseCoordinates, updatePrimaryLocation } from '../../services/locationService'

interface EventEditorModalProps {
  initial?: HistoricalEvent | null
  date: CalendarDay
  firstDrawing?: MapDrawing
  hidden: boolean
  onPick: PickDrawing
  onClose: () => void
}

const SOURCE_FIELDS = [
  ['title', '书名 / 标题'],
  ['author', '作者'],
  ['chapter', '章节'],
  ['page', '页码'],
  ['url', '网址'],
  ['note', '备注'],
] as const

// ---------- 编辑器主体 ----------

interface Draft {
  id: string
  title: string
  aliasesText: string
  start: DateDraft
  end: DateDraft
  locationName: string
  latitude: string
  longitude: string
  drawings: MapDrawing[]
  category: string
  tagsText: string
  summary: string
  description: string
  sources: Source[]
  notes: string
}

function emptyDraft(time: CalendarDay, drawing?: MapDrawing): Draft {
  const date = draftFromDate({ ...time, precision: 'day' })
  return {
    id: createId(),
    title: '',
    aliasesText: '',
    start: date,
    end: date,
    locationName: '',
    latitude: drawing ? String(drawing.points[0].latitude) : '',
    longitude: drawing ? String(drawing.points[0].longitude) : '',
    drawings: drawing ? [drawing] : [],
    category: 'politics',
    tagsText: '',
    summary: '',
    description: '',
    sources: [],
    notes: '',
  }
}

function draftFromEvent(ev: HistoricalEvent): Draft {
  return {
    id: ev.id,
    title: ev.title,
    aliasesText: (ev.aliases ?? []).join(', '),
    start: draftFromDate(ev.startDate),
    end: draftFromDate(ev.endDate),
    locationName: ev.locations[0]?.name ?? '',
    latitude: ev.locations[0] ? String(ev.locations[0].latitude) : '',
    longitude: ev.locations[0] ? String(ev.locations[0].longitude) : '',
    drawings: ev.drawings ?? [],
    category: ev.category ?? 'politics',
    tagsText: (ev.tags ?? []).join(', '),
    summary: ev.summary ?? '',
    description: ev.description ?? '',
    sources: ev.sources ? ev.sources.map((s) => ({ ...s })) : [],
    notes: ev.notes ?? '',
  }
}

export default function EventEditorModal({
  initial,
  date, firstDrawing, onPick, hidden,
  onClose,
}: EventEditorModalProps) {
  const [owner, setOwner] = useOwner(initial?.notebookId)
  const [draft, setDraft] = useState<Draft>(() =>
    initial
      ? draftFromEvent(initial)
      : emptyDraft(date, firstDrawing),
  )
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  function pick(index: number) {
    const existing = draft.drawings[index]
    onPick(existing?.kind ?? 'pin', existing?.color ?? DEFAULT_INK, (drawing) => {
      setDraft((prev) => {
        const drawings = [...prev.drawings]
        drawings[index] = drawing
        const point = drawing.points[0]
        return { ...prev, drawings, ...(index === 0 && { latitude: String(point.latitude), longitude: String(point.longitude) }) }
      })
    })
  }

  function removeDrawing(index: number) {
    setDraft((prev) => {
      const drawings = prev.drawings.filter((_, i) => i !== index)
      const point = drawings[0]?.points[0]
      return { ...prev, drawings, ...(index === 0 && point && { latitude: String(point.latitude), longitude: String(point.longitude) }) }
    })
  }

  function set<K extends keyof Draft>(key: K, val: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: val }))
  }

  function setSourceField(index: number, key: keyof Source, value: string) {
    setDraft((current) => ({
      ...current,
      sources: current.sources.map((source, i) => i === index ? { ...source, [key]: value } : source),
    }))
  }

  function splitTags(text: string): string[] {
    return text
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean)
  }

  async function handleSave() {
    if (!draft.title.trim()) {
      alert('请填写事件名称')
      return
    }

    const startDate = parseDateDraft(draft.start)
    const endDate = parseDateDraft(draft.end)
    if (!startDate || !endDate) {
      alert(`请检查${startDate ? '结束' : '开始'}日期的年份、月份或日期是否有效`)
      return
    }
    if (!isDateRangeOrdered(startDate, endDate)) {
      alert('结束日期应当等于或晚于开始日期')
      return
    }

    const originalLocations = initial?.locations ?? []
    const locationName = draft.locationName.trim()
    const hasLocation = !initial || originalLocations.length > 0
      || Boolean(locationName || draft.latitude.trim() || draft.longitude.trim())
    const coordinates = parseCoordinates(draft.latitude, draft.longitude)
    if (hasLocation && !coordinates) {
      alert(INVALID_COORDINATES_MESSAGE)
      return
    }
    if (hasLocation && !locationName) {
      alert('请填写地点名称')
      return
    }
    const locations = coordinates
      ? updatePrimaryLocation(originalLocations, { name: locationName, ...coordinates })
      : originalLocations
    const drawings = coordinates ? alignFirstDrawing(draft.drawings, coordinates) : draft.drawings
    if (drawings?.some((drawing) => !isMapDrawing(drawing))) {
      setSaveError('主要地点与图形上的其他点重合，请调整坐标或重绘图形')
      return
    }

    const sources = draft.sources.filter((source) => SOURCE_FIELDS.some(([key]) => source[key]?.trim()))
    if (sources.some((source) => !source.title.trim())) {
      alert('请为已填写的来源补上标题')
      return
    }

    const now = Date.now()
    const ev: HistoricalEvent = {
      ...initial,
      notebookId: owner,
      id: draft.id,
      title: draft.title.trim(),
      aliases: splitTags(draft.aliasesText),
      startDate,
      endDate,
      locations,
      drawings: drawings?.length ? drawings : undefined,
      category: draft.category,
      tags: splitTags(draft.tagsText),
      summary: draft.summary.trim(),
      description: draft.description.trim(),
      sources,
      notes: draft.notes.trim(),
      createdAt: initial?.createdAt ?? now,
      updatedAt: now,
    }

    setSaving(true)
    try {
      if (!owner) throw new Error("请选择所属记事本")
      await saveEvent(ev)
      onClose()
    } catch (error) {
      setSaveError('保存失败。' + (error as Error).message)
      setSaving(false)
    }
  }

  if (hidden) return null
  return (
    <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && !saving && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={initial ? '编辑历史事件' : '新建历史事件'}>
        <div className="modal-header">
          <h3>{initial ? '编辑历史事件' : '新建历史事件'}</h3>
          <button className="close-btn" disabled={saving} aria-label="关闭事件编辑" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="modal-body"><BookSelect value={owner} onChange={setOwner} />
          <div className="form-grid">
            <div className="field full">
              <label>事件名称 *</label>
              <input
                value={draft.title}
                onChange={(e) => set('title', e.target.value)}
                placeholder="例如：法国大革命"
              />
            </div>

            <div className="field full">
              <label>别名（逗号分隔）</label>
              <input
                value={draft.aliasesText}
                onChange={(e) => set('aliasesText', e.target.value)}
                placeholder="例如：French Revolution"
              />
            </div>

            <div className="field">
              <DateEditor
                label="开始时间"
                value={draft.start}
                onChange={(d) => set('start', d)}
              />
            </div>
            <div className="field">
              <DateEditor
                label="结束时间"
                value={draft.end}
                onChange={(d) => set('end', d)}
              />
            </div>

            <div className="field full">
              <label>地图标记</label>
              {draft.drawings.map((drawing, i) => <div className="event-shape" key={i}>
                <span><i style={{ backgroundColor: drawing.color }} />{DRAWING_TOOLS[drawing.kind].label} · {drawing.points.length} 点</span>
                <button className="btn btn-ghost btn-sm" onClick={() => pick(i)}>重绘</button>
                <button className="btn btn-ghost btn-sm" onClick={() => removeDrawing(i)}>移除</button>
              </div>)}
              <button className="btn btn-ghost btn-sm draw-action" onClick={() => pick(draft.drawings.length)}>
                {draft.drawings.length ? '添加图形' : '在地图上绘制'}
              </button>
            </div>

            <div className="field full">
              <label>地点名称{(!initial || initial.locations.length > 0) && ' *'}</label>
              {initial && !initial.locations.length && <small>此历史记录可暂时保留空地点。补录时请填写名称、纬度和经度。</small>}
              {!!initial?.pendingLocations?.length && <small>待核对的旧地点（保留原值）：{initial.pendingLocations.map((p) => `${p.name}（${p.latitude}, ${p.longitude}）`).join('、')}</small>}
              <input
                value={draft.locationName}
                onChange={(e) => set('locationName', e.target.value)}
                placeholder="例如：法国巴黎"
              />
            </div>

            <div className="field">
              <label>纬度{(!initial || initial.locations.length > 0) && ' *'}</label>
              <input
                value={draft.latitude}
                onChange={(e) => set('latitude', e.target.value)}
                placeholder="48.8566"
              />
            </div>
            <div className="field">
              <label>经度{(!initial || initial.locations.length > 0) && ' *'}</label>
              <input
                value={draft.longitude}
                onChange={(e) => set('longitude', e.target.value)}
                placeholder="2.3522"
              />
            </div>

            <div className="field">
              <label>分类</label>
              <select value={draft.category} onChange={(e) => set('category', e.target.value)}>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c]}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label>标签（逗号分隔）</label>
              <input
                value={draft.tagsText}
                onChange={(e) => set('tagsText', e.target.value)}
                placeholder="革命, 法国, 欧洲"
              />
            </div>

            <div className="field full">
              <label>摘要</label>
              <textarea
                value={draft.summary}
                onChange={(e) => set('summary', e.target.value)}
                placeholder="一句话概括该事件"
              />
            </div>

            <div className="field full">
              <label>详细介绍</label>
              <textarea
                style={{ minHeight: 120 }}
                value={draft.description}
                onChange={(e) => set('description', e.target.value)}
                placeholder="详细历史介绍……"
              />
            </div>

            <div className="field full">
              <label>来源</label>
              {draft.sources.map((source, i) => (
                <div key={i} className="source-editor" role="group" aria-label={`来源 ${i + 1}`}>
                  <div className="source-fields">
                    {SOURCE_FIELDS.map(([key, label]) => (
                      <label key={key} className={key === 'url' || key === 'note' ? 'source-field-wide' : ''}>
                        <span>{label}</span>
                        {key === 'note' ? (
                          <textarea value={source[key] ?? ''} onChange={(event) => setSourceField(i, key, event.target.value)} />
                        ) : (
                          <input type={key === 'url' ? 'url' : 'text'} value={source[key] ?? ''} onChange={(event) => setSourceField(i, key, event.target.value)} />
                        )}
                      </label>
                    ))}
                  </div>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      set(
                        'sources',
                        draft.sources.filter((_, idx) => idx !== i),
                      )
                    }
                  >
                    删除来源
                  </button>
                </div>
              ))}
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => set('sources', [...draft.sources, { title: '' }])}
              >
                + 添加来源
              </button>
            </div>

            <div className="field full">
              <label>个人笔记</label>
              <textarea
                value={draft.notes}
                onChange={(e) => set('notes', e.target.value)}
                placeholder="自己的备注……"
              />
            </div>
          </div>
        </div>

        <div className="modal-footer">
          {saveError && <span role="alert" className="data-error">{saveError}</span>}
          <button className="btn btn-ghost" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={saving} onClick={handleSave}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
