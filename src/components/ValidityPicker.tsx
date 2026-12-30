import { dayFromNow, longDate, MAX_DAYS, untilOf, type Validity } from '../lib/validity'

const PRESETS = [3, 7, 14, 30]

export default function ValidityPicker({ value, onChange }: { value: Validity; onChange: (v: Validity) => void }) {
  const until = untilOf(value)
  return (
    <>
      <div className="chips">
        {PRESETS.map((d) => (
          <button type="button" key={d} className={'days' in value && value.days === d ? 'on' : ''} onClick={() => onChange({ days: d })}>{d} dni</button>
        ))}
        <button type="button" className={'date' in value ? 'on' : ''} onClick={() => { if (!('date' in value)) onChange({ date: dayFromNow(value.days) }) }}>Wybierz datę</button>
      </div>
      {'date' in value && (
        <input type="date" aria-label="Ostatni dzień grupy" value={value.date} min={dayFromNow(0)} max={dayFromNow(MAX_DAYS)}
          onChange={(e) => onChange({ date: e.target.value })} />
      )}
      <small className="muted">{until ? `Działa do ${longDate(until)} włącznie.` : `Wybierz dzień od dziś, maksymalnie ${MAX_DAYS} dni do przodu.`}</small>
    </>
  )
}
