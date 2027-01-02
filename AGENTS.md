# Ski Tracker

Aplikacja React i TypeScript w `src/` działa jako PWA i przez Capacitor na Androidzie.
API w `worker/src/` korzysta z Cloudflare Workers i Durable Objects.
Powiązania usług definiuje `wrangler.jsonc`. Skrypty danych ośrodków są w `scripts/`.

## Praca lokalna

Uruchamiaj polecenia z katalogu głównego repozytorium.

- `npm run dev` uruchamia Vite. `npm run dev:api` uruchamia lokalny Worker na porcie 8787.
- `npm run typecheck` sprawdza typy aplikacji i Workera. `npm run build` buduje PWA.
- Po zmianach mapy lub GPS sprawdź zachowanie bez sieci i przy odmowie dostępu do lokalizacji.
- Zmieniaj źródła. Pliki w `dist/` i zasoby WWW Androida powstają podczas budowania.
- Wdrożenie przez `npm run deploy` wymaga wyraźnego zlecenia.

## Konfiguracja i prywatność

Przykłady ustawień są w `.env.example`. W PWA domyślnie używaj `/api`.
Dla Androida ustaw publiczny adres Workera w `VITE_API_URL` przed budowaniem.
Sekrety Workera przechowuj lokalnie w `.dev.vars`. Wszystkie wartości `VITE_*` trafiają do klienta.
W testach i raportach używaj syntetycznych tras. Nie ujawniaj pozycji użytkowników,
kodów zaproszeń ani danych uwierzytelniających urządzeń.
