import type { Source } from '../../models/types'
import { sourceHref } from '../../services/sourceService'

export default function SourceDetails({ sources = [] }: { sources?: Source[] }) {
  if (sources.length === 0) return null

  return (
    <section className="detail-section">
      <h4>来源</h4>
      <ul className="source-list">
        {sources.map((source, index) => {
          const href = sourceHref(source.url)
          const citation = [source.author, source.chapter, source.page && `第 ${source.page} 页`].filter(Boolean).join(' · ')
          return (
            <li key={index}>
              <strong>{source.title}</strong>
              {citation && <p>{citation}</p>}
              {source.url && (
                <p>{href ? <a href={href} target="_blank" rel="noreferrer">{source.url}</a> : source.url}</p>
              )}
              {source.note && <p className="source-note">{source.note}</p>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
