# Ski Tracker

**Na żywo:** https://ski.fmazurkiewicz.dev — każdy push na `main` wdraża się automatycznie (Cloudflare Workers Builds).

Prywatna mapa stoku: trasy i wyciągi z OpenStreetMap, pozycje członków grupy na żywo.
Grupa = 6-znakowy kod, który założyciel podaje ekipie. Bez rejestracji, bez sklepów.

**Stack:** Vite + React + TypeScript, MapLibre GL (zimowy styl, teren 3D Mapterhorn),
Cloudflare Workers + Durable Objects (backend i hosting w jednym), Capacitor (Android).

## Platformy
| | iPhone | Android |
|---|---|---|
| Forma | PWA (Safari → „Do ekranu początkowego”) | aplikacja APK z GitHub Releases |
| GPS | tylko przy otwartej aplikacji (opcja „nie wygaszaj ekranu”) | **w tle**, też przy zablokowanym ekranie |

## Architektura
```
telefon ──HTTPS/WebSocket──▶ Worker (ski-tracker.<konto>.workers.dev)
                              ├── /           → pliki PWA (./dist)
                              └── /api/*      → API
                                    ├── GroupDO   jedna grupa: członkowie, pozycje, WebSockety, wygasanie
                                    ├── DeviceDO  jedno urządzenie: sekret i lista jego grup
                                    └── CodesDO   katalog kod → grupa
```
- Telefon sam tworzy anonimową tożsamość (`deviceId` + sekret w localStorage).
- Pozycje: PWA przez WebSocket grupy, Android przez natywne HTTP (działa w tle).
- Grupa wygasa po 1–30 dniach (alarm Durable Object) — wtedy znikają wszystkie jej dane.

## Pierwsze uruchomienie (Mac)
```bash
npm install
npm run resorts          # trasy z OpenStreetMap → public/resorts/
npx wrangler login       # logowanie do Cloudflare w przeglądarce (raz)
npm run deploy           # build + wrangler deploy
```
Aplikacja: **https://ski.fmazurkiewicz.dev** (własna domena, `routes` w `wrangler.jsonc`)
oraz zapasowo `https://ski-tracker.<twoja-nazwa>.workers.dev`.

## Test na telefonie bez konta Cloudflare
```bash
npm run telefon
```
Uruchamia aplikację z backendem lokalnie i tunel HTTPS — w terminalu pojawi się adres i kod QR.
`…/?sim=1` włącza symulację jazdy po trasie, `?sim=0` ją wyłącza.

## Praca nad kodem
```bash
npm run dev:api   # Worker + Durable Objects lokalnie na :8787
npm run dev       # Vite na :5173, /api przekierowane do Workera
npm run typecheck
```

## Automatyczny deploy (Cloudflare Workers Builds)
Każdy push na `main` buduje i wdraża aplikację na https://ski.fmazurkiewicz.dev.
Konfiguracja (raz): Cloudflare → Workers & Pages → **ski-tracker** → Settings → **Builds** → **Connect**
→ GitHub → repo `skitracker`, gałąź `main`, Build command `npm run build`, Deploy command `npx wrangler deploy`.
Repo może być prywatne. Workflow „Aktualizuj trasy” (ręcznie lub 1. dnia miesiąca w sezonie) commituje
nowe trasy, a push uruchamia deploy. `deploy.yml` w GitHub Actions to zapasowy deploy uruchamiany ręcznie.
Settings → Actions → General → Workflow permissions: **Read and write** (żeby workflow tras mógł commitować).

## Android (APK)
Jednorazowo klucz podpisu (zachowaj plik i hasła — innym kluczem aktualizacja się nie zainstaluje):
```bash
keytool -genkeypair -v -keystore skitracker.jks -alias skitracker -keyalg RSA -keysize 2048 -validity 10000
base64 -i skitracker.jks | pbcopy
```
Sekrety w GitHubie: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`,
`ANDROID_KEY_PASSWORD` oraz `VITE_API_URL` = adres Workera.
Wydanie: `git tag v0.1.0 && git push --tags` → Releases → `SkiTracker.apk`.
Na telefonie: lokalizacja „Zezwalaj zawsze”, powiadomienia, bez optymalizacji baterii.

## Ośrodki
- Lista i obszary: `scripts/resorts.json` — dodaj ośrodek i uruchom `npm run resorts <id>`.
- Paczki: `public/resorts/<id>.geojson` + `index.json` (wersja = data). Telefony pobierają nowe po deployu.

- `region` i `area` w `resorts.json` układają wyszukiwarkę tras (region → ośrodek → trasa).
- Wysokości punktów dopisuje `scripts/elevation.py` (uruchamia się sam przy pobieraniu tras).

## Dodawanie ośrodków z aplikacji
Lupa → **+ Dodaj ośrodek** → nazwa → obszar na mapie → hasło. Worker uruchamia workflow `add-resort.yml`, który pobiera
trasy i teren, sprawdza je i commituje na `main`; deploy publikuje ośrodek. Limity: jeden naraz, 5 na dobę.

Włączenie (raz):
1. GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate: tylko repo `skitracker`,
   Permissions → Repository → **Actions: Read and write**. Zapisz datę ważności, po niej trzeba go odnowić.
2. `npx wrangler secret put GITHUB_TOKEN` i wklej token.
3. `npx wrangler secret put ADD_RESORT_PASSWORD` i wpisz hasło (najlepiej kilka słów).

Ręcznie: wpis w `scripts/resorts.json`, potem `npm run resorts <id>` i `python3 scripts/build_terrain.py`.
Aplikacja na Androida pobiera nowe ośrodki z serwera (`VITE_API_URL`), bez nowego APK.

## Zjazd trasą („Zobacz na żywo”)
Dotknij trasy na mapie albo znajdź ją lupą. Widok zza pleców narciarza lub snowboardzisty (kobieta / mężczyzna,
wybór zapamiętany na telefonie, kurtka w kolorze z grupy), pauza, prędkość 1×/2×/3× i przewijanie po profilu wysokości.
- `src/lib/routes.ts` łączy odcinki OSM o tej samej nazwie i numerze w jedną trasę.
- `src/ride/` to scena three.js: przebieg tras, wysokości, granice lasów i wyciągi są prawdziwe;
  pojedyncze drzewa, szerokość stoku i tyczki są umowne.
- Oznaczenia (`src/ride/signs.ts`): znaczniki z numerem trasy, tablica na starcie i drogowskazy na rozjazdach liczone z przebiegu tras w OSM.
- Wyciągi (`src/ride/lifts.ts`): gondole, krzesełka i orczyki według typu z OSM, poruszają się po linach.
- `public/terrain/` to skompresowany teren i lasy (`scripts/build_terrain.py`). Po dodaniu ośrodka uruchom:
  `pip install -r scripts/requirements-terrain.txt && python3 scripts/build_terrain.py`.

Wysokości: Terrain Tiles (Mapzen, AWS Open Data). Dane tras © OpenStreetMap contributors (ODbL). Podkład OpenFreeMap, teren Mapterhorn.

## Pozycje
Serwer trzyma tylko ostatnią pozycję każdej osoby. Znika po „Pauzie”, wyjściu z grupy, jej końcu
albo po 24 godzinach bez aktualizacji.

## Limity darmowego planu Cloudflare
100 000 żądań Workera dziennie; wiadomości WebSocket do Durable Objects liczą się 20:1.
10 osób wysyłających pozycję co 10 s przez cały dzień to ok. 1–2% limitu. Nic nie usypia.
