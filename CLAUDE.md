# Industry Giant 3 — notatki dla agentów

Przeglądarkowy tycoon przemysłowy: TypeScript strict + Vite, Canvas 2D, vanilla DOM, Vitest.
**Żadnych zależności runtime.** Tekst w grze, README i commity — po polsku; komentarze w kodzie po angielsku.

**Przed pierwszą zmianą przeczytaj `docs/CONTRACTS.md`** — moduły, usługi, zdarzenia, API do odczytu,
changelog kontraktu. Zmieniasz publiczne API / `core/` → dopisz wiersz do changelogu na jego końcu.

## Komendy

```bash
npm run typecheck          # tsc (noUnusedLocals włączone — nieużywany import = błąd)
npm test                   # Vitest, ~30 s
npm run build              # typecheck + vite build
npm run dev                # http://localhost:5173/?autostart&seed=123&size=64, w konsoli window.ig3
npm run fingerprint:record # odcisk symulacji PRZED refactorem…
npm run fingerprint        # …i PO nim: musi przejść bez zmian
IG3_LONG=1 npx vitest run longrun   # długie testy (180 lat, ~40 min)
npm run smoke              # UI w Chromium: wszystkie panele, inspektory, narzędzia, nakładki, zoom; błąd = dowolny błąd/ostrzeżenie w konsoli (~1 min, wymaga Playwright)
```

## Architektura w skrócie

- `src/main.ts` inicjalizuje moduły w kolejności: world → economy → logistics → ai → game → render → input → ui → audio.
  Rejestracja tego samego klawisza później **nadpisuje** wcześniejszą (w DEV ostrzeżenie w konsoli) —
  przed dodaniem skrótu sprawdź `registerHotkey` i przyciski paska z `hotkey`.
- Akcje gameplayowe między modułami idą przez `ctx.services.<moduł>` (UI i AI nie zmieniają stanu bezpośrednio).
  UI/render nie importują `economy/`; potrzebny odczyt → opcjonalna metoda usługi albo moduł w `core/`.
- Wspólne skale/reguły w `core/`: `core/shop.ts` (zasięg sklepu, progi obrotów), `core/morale.ts` (płace, morale),
  `core/catchment.ts` (mieszkańcy w zasięgu). Nie kopiuj progów do UI/render — importuj stąd.
- Logistyka: `vehicles.ts` (symulacja ruchu, przystanki), `traffic.ts` (kolejki, `Vehicle.jam`),
  `cityTraffic.ts` (ruch miejski), `fleet.ts` (kupno/sprzedaż/przypisanie). Odczyty dla UI/render/AI: `logistics/api.ts`.
- Inspektor budynku (`ui/panels/inspector/building.ts`): każda część okna to osobna funkcja-sekcja;
  nowy blok = nowa sekcja dopisana w `renderBuildingInspector`, nie rozbudowa istniejącej.

## Determinizm (zapis → wczytanie musi kontynuować grę bit w bit)

- Losowość tylko z `core/rng.ts` (`Math.random` wyłącznie dla ziarna nowej gry); żadnego czasu systemowego w symulacji.
- Cache runtime wpływające na symulację muszą być równe świeżemu przeliczeniu: kluczuj po **dokładnych**
  danych wejściowych (wzór: `syncCityTraffic` → generacja), nigdy po hashu.
- Iteruj po encjach w stałej kolejności (klucze liczbowe rosnąco, sortuj gdy łączysz źródła).
- Strażnicy: test „save → load mid-game continues bit-identically” (`core/longrun.test.ts`) i odcisk (`npm run fingerprint`).

## Refactor

1. `npm run fingerprint:record` na czystym drzewie.
2. Zmiany. Czysty refactor = `npm run fingerprint` przechodzi; zmiana balansu/zachowania = odcisk się zmienia (to oczekiwane — powiedz o tym).
3. UI nie jest objęte `npm test`: uruchom `npm run smoke`; nowy panel / narzędzie / klawisz → dopisz do `scripts/smoke.mjs`.
4. Martwe eksporty: nic ich nie wyłapuje automatycznie — przy usuwaniu funkcji sprawdź, czy nie osierociła innych.
