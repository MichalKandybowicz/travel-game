# Opóźnienie po zagraniu karty — 29.12.2026

## Pomiar w przeglądarce

Chrome DevTools, lokalny Vite w trybie deweloperskim, bez ograniczania CPU.
Plansza: seed `JUNGLE-92841`, 12 płatków, krawędź 9, 2604 pola, jeden gracz,
bez mgły i smoków. Osobno zamontowane rzeczywiste komponenty PlayerHand i
HexMap. Kliknięto „Użyj”, a następnie „Ruch +2” Leśnego adepta. Początkowa
pula: GREEN 3, BLUE 4, YELLOW 4, WILD 4.

Obsługa zagrania wywoływała rzeczywistą funkcję playCard na sklonowanym
stanie, a wynik przechodził przez JSON, aby odtworzyć nowe referencje obiektów
po wiadomości Socket.IO. Po poprawce wynik trafiał przez tę samą funkcję
reuseUnchangedMapTiles co aktualizacja gry w store.

| Pomiar                                                |   Przed |     Po |
| ----------------------------------------------------- | ------: | -----: |
| Od obsługi zagrania do drugiego requestAnimationFrame | 2882 ms | 119 ms |
| Początkowy render React (Profiler actualDuration)     | 2648 ms |  60 ms |

To pojedyncze lokalne próby, nie percentyle ani obietnica czasu na każdym
urządzeniu. Drugi requestAnimationFrame jest przybliżeniem czasu udostępnienia
zaktualizowanego widoku, nie pomiarem fizycznego wyświetlenia obrazu.
Scenariusz nie obejmuje transmisji sieciowej ani zapisu MongoDB.

## Przyczyny i poprawki

- Każda wiadomość o zagraniu karty tworzyła nową tablicę pól, unieważniając
  memoizację geometrii. Klient zachowuje poprzednią tablicę tylko wtedy, gdy
  wszystkie pola i wszystkie ich właściwości pozostają identyczne.
  Nowe dane graczy i pozostałe metadane mapy są przyjmowane zawsze.
- Przy przeliczaniu połączeń bonusy terenów wielokrotnie indeksowały mapę.
  Bonusy są teraz przygotowywane raz, podobnie jak w planowaniu botów.
- Wyszukiwanie dostępnych ruchów również korzysta z przygotowanych bonusów.
  W osobnym pomiarze Node na tej samej wielkości mapy i sześciu graczach
  pula po 4 punkty każdego koloru dawała 26 dostępnych pól: czas obliczeń
  spadł z 256 ms do około 3 ms.
- Pierwszy render nie tworzy już wszystkich pól przed pomiarem proporcji
  widoku. Używa tymczasowo proporcji 1:1, po czym ResizeObserver podaje
  rzeczywiste wymiary.
- Brak smoków nie uruchamia dodatkowej aktualizacji stanu i renderu mapy.
- Serwer oblicza koszty dojścia do wszystkich celów jednym wyszukiwaniem
  od celów. Wynik jest współdzielony przez graczy i odbiorców jednego emitRoom,
  zamiast wielokrotnego wyszukiwania drogi dla każdej pary gracz–odbiorca.
  Nie jest przechowywany między aktualizacjami gry.

## Weryfikacja

- Nowe testy klienta: zachowanie referencji tylko dla identycznych pól;
  unieważnianie przy zmianie terenu, kosztu, blokady, widoczności,
  współrzędnych, kolejności i identyfikatora gry.
- Test wszystkich kosztów do wielu celów względem niezależnego relaksowania
  krawędzi, z przeszkodami i odizolowanym polem.
- Test identyczności publicznych stanów przy współdzieleniu rankingu między
  odbiorcami. Istniejące testy ruchu, skrótów i mgły nadal są wykonywane.
- Build całego monorepo przechodzi. Pozostały wcześniejsze niepowodzenia
  dotyczące wartości kart: 5 testów silnika i 2 testy botMovement.
- ESLint zmienionych plików wykazuje tylko sześć wcześniejszych problemów
  hooków w HexMap.

Pomiar obliczeń serwera i dostępnych ruchów można powtórzyć:

```sh
npx tsx scripts/benchmark-card-updates.ts
```
