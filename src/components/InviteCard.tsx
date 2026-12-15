import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { inviteUrl, shareInvite } from '../lib/invite'

type Props = { code: string; groupName: string; onMessage?: (t: string) => void }

/** Duży kod grupy, QR do zeskanowania aparatem i przycisk udostępniania. */
export default function InviteCard({ code, groupName, onMessage }: Props) {
  const [qr, setQr] = useState<string | null>(null)
  useEffect(() => {
    QRCode.toDataURL(inviteUrl(code), { margin: 1, width: 360, color: { dark: '#0b1f44', light: '#ffffff' } })
      .then(setQr).catch(() => setQr(null))
  }, [code])

  return (
    <div className="invite">
      <p className="invite-label">Kod grupy</p>
      <p className="invite-code" aria-label={`Kod grupy ${code.split('').join(' ')}`}>
        {code.split('').map((c, i) => <span key={i}>{c}</span>)}
      </p>
      {qr && <img className="invite-qr" src={qr} alt="Kod QR z linkiem do dołączenia" width={180} height={180} />}
      <p className="invite-hint">Zeskanuj aparatem albo wyślij link — kod wpisze się sam.</p>
      <button className="primary wide" onClick={async () => {
        const msg = await shareInvite(code, groupName)
        if (msg) onMessage?.(msg)
      }}>Wyślij zaproszenie</button>
    </div>
  )
}
