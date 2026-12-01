import Icon from '../Icon'
import { useState } from 'react'
import type { DrawingKind, DrawingOwner, MapDrawing } from '../../models/types'
import { DRAWING_TOOLS } from '../../models/drawings'
import { ICON_PATHS } from './drawingLayers'

interface Props {
  owner: DrawingOwner
  sketch: MapDrawing | null
  color: string
  locked: boolean
  onOwner: (owner: DrawingOwner) => void
  onTool: (kind: DrawingKind) => void
  onColor: (color: string) => void
}

export default function DrawingToolbar({ owner, sketch, color, locked, onOwner, onTool, onColor }: Props) {
  const [expanded, setExpanded] = useState(true)
  return (
    <aside className="drawing-toolbar" aria-label="地图绘图工具">
      <button className="tools-heading" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <Icon name="pen" />绘图工具 <Icon name="chevron" />
      </button>
      <div className="tools-reveal" ref={(node) => { if (node) node.inert = !expanded }} aria-hidden={!expanded}>
        <div className="tools-content">
          <div className="owner-switch" role="group" aria-label="标记归属">
            <button aria-pressed={owner === 'event'} disabled={locked} onClick={() => onOwner('event')}>事件标记</button>
            <button aria-pressed={owner === 'annotation'} disabled={locked} onClick={() => onOwner('annotation')}>独立标记</button>
          </div>
          <div className="drawing-tools">
            {(Object.keys(DRAWING_TOOLS) as DrawingKind[]).map((kind) => (
              <button key={kind} aria-pressed={sketch?.kind === kind} title={DRAWING_TOOLS[kind].hint} onClick={() => onTool(kind)}>
                <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d={ICON_PATHS[kind]} />
                </svg>
                {DRAWING_TOOLS[kind].label}
              </button>
            ))}
          </div>
          <label className="ink-field">颜色 <input type="color" aria-label="标记颜色" value={color} onChange={(e) => onColor(e.target.value)} /></label>
        </div>
      </div>
    </aside>
  )
}
