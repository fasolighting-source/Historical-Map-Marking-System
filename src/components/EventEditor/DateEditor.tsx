import type { HistoricalDate } from '../../models/types'
import { formatDate, isValidHistoricalDate } from '../../services/dateService'

export interface DateDraft {
  year: string
  month: string
  day: string
  bce: boolean
  precision: HistoricalDate['precision']
}

export function draftFromDate(date: HistoricalDate): DateDraft {
  return {
    year: String(Math.abs(date.year)),
    month: date.month?.toString() ?? '',
    day: date.day?.toString() ?? '',
    bce: date.year < 0,
    precision: date.precision,
  }
}

export function parseDateDraft(draft: DateDraft): HistoricalDate | undefined {
  const year = Number(draft.year)
  if (!Number.isSafeInteger(year) || year < 1) return

  const date: HistoricalDate = { year: draft.bce ? -year : year, precision: draft.precision }
  if (date.precision === 'month' || date.precision === 'day') date.month = Number(draft.month)
  if (date.precision === 'day') date.day = Number(draft.day)
  return isValidHistoricalDate(date) ? date : undefined
}

export default function DateEditor({
  value,
  onChange,
  label,
}: {
  value: DateDraft
  onChange: (d: DateDraft) => void
  label: string
}) {
  function setPrecision(precision: HistoricalDate['precision']) {
    const enteredYear = Number(value.year)
    let year = value.year
    if (Number.isSafeInteger(enteredYear) && enteredYear > 0) {
      if (precision === 'century') {
        year = String(value.bce ? Math.ceil(enteredYear / 100) * 100 : Math.floor((enteredYear - 1) / 100) * 100 + 1)
      } else if (precision === 'decade') {
        const firstYear = value.bce ? Math.ceil(enteredYear / 10) : Math.floor(enteredYear / 10)
        year = String(Math.max(1, firstYear * 10))
      }
    }
    onChange({ ...value, precision, year })
  }

  const preview = parseDateDraft(value)

  return (
    <div className="date-editor">
      <div className="date-editor-row">
        <label className="cb">
          <input
            type="checkbox"
            checked={value.bce}
            onChange={(e) => onChange({ ...value, bce: e.target.checked })}
          />
          公元前
        </label>
        <input
          type="number"
          min={1}
          value={value.year}
          onChange={(e) => onChange({ ...value, year: e.target.value })}
          placeholder="年份"
          aria-label={`${label}年份`}
        />
        <select aria-label={`${label}精度`} value={value.precision} onChange={(e) => setPrecision(e.target.value as HistoricalDate['precision'])}>
          <option value="year">年</option>
          <option value="month">月</option>
          <option value="day">日</option>
          <option value="decade">年代</option>
          <option value="century">世纪</option>
          <option value="approximate">约（模糊）</option>
        </select>
      </div>
      {(value.precision === 'month' || value.precision === 'day') && (
        <div className="date-editor-row">
          <input
            type="number"
            min={1}
            max={12}
            value={value.month}
            onChange={(e) => onChange({ ...value, month: e.target.value })}
            placeholder="月"
            aria-label={`${label}月份`}
          />
          {value.precision === 'day' && (
            <input
              type="number"
              min={1}
              max={31}
              value={value.day}
              onChange={(e) => onChange({ ...value, day: e.target.value })}
              placeholder="日"
              aria-label={`${label}日期`}
            />
          )}
        </div>
      )}
      <div className="date-editor-preview">{label}：{preview ? formatDate(preview) : '待填写有效日期'}</div>
    </div>
  )
}
