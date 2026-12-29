# Dalszy audyt wydajności — 29.12.2026

## Zmierzone problemy

Node/tsx, seed JUNGLE-92841, 12 płatków, krawędź 9, 2604 pola, jeden gracz
na pierwszym starcie, bez mgły. Każdy wariant uruchomiony w osobnym procesie.
Pula oznacza tyle samo punktów GREEN, BLUE, YELLOW i WILD.

| Punkty każdego koloru | Smoki | Dostępne pola |                     Czas wyszukiwania | heapUsed po obliczeniu |
| --------------------: | ----: | ------------: | ------------------------------------: | ---------------------: |
|                     4 |     0 |            61 |                                 12 ms |                  40 MB |
|                     8 |     0 |           166 |                                224 ms |                 113 MB |
|                    12 |     0 |           262 |                               2333 ms |                 988 MB |
|                     4 |     3 |            61 |                                733 ms |                  34 MB |
|                     8 |     3 |             — | próba przekroczyła limit procesu 12 s |                      — |

Pamięć odczytano przez process.memoryUsage().heapUsed bez wymuszenia GC.
To nie jest dowód wycieku ani pomiar szczytu pamięci. Wyniki to pojedyncze
lokalne próby obliczeń, nie pomiar FPS ani opóźnienia całego kliknięcia.
Limit 12 s obejmował także utworzenie mapy i serializację.

Źródła:

- getReachableMovePaths przechowuje stany pola z różnymi saldami zasobów,
  kopie stanu gracza i kopie dotychczasowej ścieżki. Liczba stanów szybko
  rośnie z pulą ruchu. visited usuwa dopiero dokładnie identyczne stany
  podczas zdejmowania z kolejki.
- dragonDistance wyszukuje pole każdego smoka przez tiles.find.
  Wyszukiwanie powtarza się przy sprawdzaniu blokady, możliwości opłacenia
  ruchu i symulacji płatności, dla wielu wariantów ruchu.
- HexMap przelicza reachablePaths po każdej zmianie obiektu game, także po
  zmianach niepowiązanych z ruchem, np. zdobyciu złota.

Priorytet: indeks pozycji smoków i informacje o ich wpływie przygotowywane
raz na przebieg planowania; następnie ograniczenie liczby stanów wyszukiwania
oraz zastąpienie kopiowanych ścieżek odwołaniami do poprzedników.
Przy usuwaniu zdominowanych stanów trzeba uwzględnić punkty WILD, liczbę
kroków i zużycie skrótu/prowadzenia/klątwy. Sama suma punktów nie wystarcza.

Pomiar powtarzalny (argumenty: punkty każdego koloru, liczba smoków):

```sh
npx tsx scripts/benchmark-reachability.ts 4 0
npx tsx scripts/benchmark-reachability.ts 4 3
```

Wariant 12/0 potrafi zużyć około 1 GB sterty w tej próbie, a 8/3 działa długo;
nie są domyślnymi scenariuszami skryptu.

## Kolejne miejsca do sprawdzenia

Potwierdzone w kodzie; wpływ poniższych elementów wymaga osobnego pomiaru:

1. Animacja smoków wywołuje setDragonRenderPositions co klatkę w HexMap.
   Ruchomy pionek gracza już aktualizuje tylko swoją grupę SVG, ale smoki
   nadal powodują render mapy. Nawet nieruchome smoki wywołują aktualizację
   stanu po otrzymaniu nowej tablicy dragons.
2. Przeciąganie wykonuje setView dla każdego pointermove. Przy dużej
   częstotliwości myszy warto łączyć zmiany w jeden requestAnimationFrame.
3. Przy oddaleniu planszy rośnie liczba widocznych ikon, kosztów i osobnych
   gradientów połączeń. Testować poziomy szczegółowości, szczególnie na
   słabszym GPU i z animowanymi strefami smoków.
4. DeckPreview renderuje CardList we wszystkich stosach także w zamkniętym
   dialogu. Przeglądarka go nie maluje, ale React nadal buduje i uzgadnia
   zawartość. Sprawdzić tworzenie pełnej zawartości dopiero przy otwarciu.
5. Każda akcja rozsyła cały stan z mapą. W tej próbie jeden JSON miał około
   262 kB przed kompresją i narzutem protokołu. To także koszt dekodowania
   po stronie klienta; zachowanie referencji mapy nie ogranicza transmisji.
   Zmierzyć osobno wersjonowanie mapy i wiadomości różnicowe.
6. emitRoom czeka na zapis MongoDB przed wysłaniem aktualizacji. Samo
   structuredClone w próbie zajęło około 2 ms; czas MongoDB nie był mierzony.
   Potrzebne osobne znaczniki czasu zapisu, kolejki i wysyłki, zanim zmieni
   się zasady trwałości stanu.

## Proponowane testy

| Test               | Warianty                                                                                 | Co mierzyć / sprawdzać                                                      |
| ------------------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Dostępne ruchy     | pule 4/8/12, 0/1/3 smoki, skrót, prowadzenie, klątwa +1, dowolne punkty                  | czas, pamięć, identyczny zbiór pól, poprawna płatność każdej ścieżki        |
| Gra w przeglądarce | wersja produkcyjna, mała/maksymalna mapa, słabszy CPU                                    | p50/p95 od kliknięcia do aktualizacji, zadania ponad 50 ms, liczba renderów |
| Poruszanie kamerą  | szeroki widok, bliski widok, obrót, przeciąganie i zoom przez 10 s                       | odstępy klatek, czas skryptów i malowania, liczba węzłów SVG                |
| Smoki              | jednoczesny ruch trzech smoków, kliknięcie karty w trakcie, aktualizacja bez ruchu smoka | renderowanie mapy, brak skoków i restartów animacji                         |
| Mgła i pieczęcie   | odkrycie terenu, ponowne ukrycie kosztów, zajęcie/zwolnienie pola                        | czas aktualizacji i brak starych podświetleń po optymalizacji               |
| Sieć i zapis       | kilku klientów, opóźniona sieć, wolny zapis, szybka seria kart                           | rozmiar i liczba wiadomości, kolejka zapisu, czas serwera i klienta osobno  |
| Dłuższa rozgrywka  | 30 min, wiele tur, otwieranie/zamykanie sklepu i talii, rozłączenie i powrót             | trend pamięci po GC, liczba listenerów, timerów i węzłów DOM                |
| Wiele pokojów      | kilka aktywnych gier z botami                                                            | opóźnienie event loop serwera i reakcja gry bez botów                       |

Czasy wydajności lepiej raportować benchmarkiem i profilowaniem niż kruchymi
asercjami milisekundowymi w zwykłych testach jednostkowych. Testy poprawności
powinny porównywać wyniki zoptymalizowanego wyszukiwania z dotychczasowym
algorytmem na małych mapach i zestawach zasobów.
