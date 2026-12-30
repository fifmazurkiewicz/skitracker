import { useRiderProfile } from '../lib/rider'

const SPORTS = [['ski', 'Narty'], ['board', 'Snowboard']] as const
const SEXES = [['f', 'Kobieta'], ['m', 'Mężczyzna']] as const

export default function RiderPicker() {
  const [rider, save] = useRiderProfile()
  return (
    <div className="rider-picker">
      <div className="tabs" role="group" aria-label="Sprzęt">
        {SPORTS.map(([id, label]) => (
          <button key={id} type="button" className={rider.sport === id ? 'on' : ''} aria-pressed={rider.sport === id}
            onClick={() => save({ ...rider, sport: id })}>{label}</button>
        ))}
      </div>
      <div className="tabs" role="group" aria-label="Postać">
        {SEXES.map(([id, label]) => (
          <button key={id} type="button" className={rider.sex === id ? 'on' : ''} aria-pressed={rider.sex === id}
            onClick={() => save({ ...rider, sex: id })}>{label}</button>
        ))}
      </div>
    </div>
  )
}
