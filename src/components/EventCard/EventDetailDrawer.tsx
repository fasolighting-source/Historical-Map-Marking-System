import type { HistoricalEvent } from '../../models/types'
import { categoryLabel, categoryColor } from '../../models/types'
import { formatDateRange } from '../../services/dateService'
import { BookName } from '../Notebooks'
import SourceDetails from './SourceDetails'

interface EventDetailDrawerProps {
  event: HistoricalEvent
  onClose: () => void
  onEdit: (ev: HistoricalEvent) => void
  onDelete: (ev: HistoricalEvent) => void
}

export default function EventDetailDrawer({
  event,
  onClose,
  onEdit,
  onDelete,
}: EventDetailDrawerProps) {
  const loc = event.locations[0]

  return (
    <div className="overlay right" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="drawer">
        <div className="drawer-header">
          <div>
            <h3 style={{ fontSize: 18 }}>{event.title}</h3><BookName id={event.notebookId}/>
            {event.aliases && event.aliases.length > 0 && (
              <div className="detail-aliases">
                {event.aliases.join(' · ')}
              </div>
            )}
          </div>
          <button className="close-btn" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="drawer-body">
          <div className="detail-section">
            <div className="detail-row">
              <span className="detail-label">时间</span>
              <span>{formatDateRange(event.startDate, event.endDate)}</span>
            </div>
            <div className="detail-row">
              <span className="detail-label">地点</span>
              <span>
                {loc ? loc.name : '—'}
                {loc && (
                  <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>
                    {' '}
                    ({loc.latitude.toFixed(3)}, {loc.longitude.toFixed(3)})
                  </span>
                )}
              </span>
            </div>
            <div className="detail-row">
              <span className="detail-label">分类</span>
              <span>
                <span className="cat-dot" style={{ background: categoryColor(event.category) }} />
                {categoryLabel(event.category)}
              </span>
            </div>
            {event.tags.length > 0 && (
              <div className="detail-row">
                <span className="detail-label">标签</span>
                <span>
                  {event.tags.map((t) => (
                    <span className="tag" key={t}>
                      {t}
                    </span>
                  ))}
                </span>
              </div>
            )}
          </div>

          {event.summary && (
            <div className="detail-section">
              <h4>摘要</h4>
              <p>{event.summary}</p>
            </div>
          )}

          {event.description && (
            <div className="detail-section">
              <h4>详细介绍</h4>
              <p style={{ whiteSpace: 'pre-wrap' }}>{event.description}</p>
            </div>
          )}

          <SourceDetails sources={event.sources} />

          {event.notes && (
            <div className="detail-section">
              <h4>个人笔记</h4>
              <p style={{ whiteSpace: 'pre-wrap' }}>{event.notes}</p>
            </div>
          )}

          <div className="detail-meta">
            创建于 {new Date(event.createdAt).toLocaleDateString('zh-CN')}
          </div>
        </div>

        <div className="drawer-footer">
          <button className="btn btn-primary" onClick={() => onEdit(event)}>
            编辑
          </button>
          <button className="btn btn-danger" onClick={() => onDelete(event)}>
            删除
          </button>
        </div>
      </div>
    </div>
  )
}
