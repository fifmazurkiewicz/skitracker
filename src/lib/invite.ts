export function inviteUrl(code: string) {
  return `${location.origin}${import.meta.env.BASE_URL}?join=${code}`
}

/** Udostępnij zaproszenie (systemowy arkusz) albo skopiuj; zwraca komunikat dla użytkownika lub null. */
export async function shareInvite(code: string, groupName: string): Promise<string | null> {
  const url = inviteUrl(code)
  const text = `Dołącz do grupy „${groupName}” w Ski Tracker. Kod: ${code}`
  try {
    if (navigator.share) { await navigator.share({ title: 'Ski Tracker', text, url }); return null }
    await navigator.clipboard.writeText(`${text}\n${url}`)
    return 'Skopiowane, wklej ekipie'
  } catch {
    return null // użytkownik anulował
  }
}
