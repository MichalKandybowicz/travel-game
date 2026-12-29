# Planowanie botów — 29.12.2026

Lokalny pomiar Node/tsx, seed `JUNGLE-92841`, 12 płatków, krawędź 9,
2604 pola, dwóch graczy, bez mgły i smoków. Ten sam stan i definicje kart
przed i po zmianie; pomiar obejmuje obliczenia, bez sieci i celowej pauzy
350 ms między akcjami bota.

| Operacja                                   |     Przed | Po (dwie próby) |
| ------------------------------------------ | --------: | --------------: |
| Wybór startu                               | 20 066 ms |        59–64 ms |
| Przygotowanie wiedzy po ustawieniu pionków |  5 138 ms |            2 ms |
| Wyznaczenie trasy                          |  2 030 ms |          7–9 ms |

Start pozostał `hex_-2_8`, pierwszy krok `hex_-1_7`, długość trasy 179.
Czasy są orientacyjne i zależą od sprzętu; nie są pomiarem całej tury.

Przyczyny opóźnień:

- Obliczenie bonusu terenu budowało indeks całej planszy dla kolejnych
  krawędzi grafu, wielokrotnie przy każdym porównywanym miejscu startowym.
- Przygotowanie wiedzy bota liczyło odległości do mety wszystkich graczy,
  mimo że bot usuwa te rankingi z otrzymanego stanu.
- Rankingi dla klientów również wielokrotnie indeksowały te same pola.

Zmiany przygotowują bonusy terenu raz na przebieg planowania, a przy wyborze
startu współdzielą je między kandydatami. Wyszukiwanie sąsiadów w rankingu
używa indeksu współrzędnych. Bot pomija niepotrzebne rankingi; klienci nadal
je otrzymują. Serializacja mgły korzysta ze wspólnego indeksu bonusów.
Nie zastosowano trwałego cache tablicy mapy: pola mogą być modyfikowane,
a wtedy koszty muszą zostać ponownie obliczone.

Uruchomienie pomiaru z katalogu głównego:

```sh
npx tsx scripts/benchmark-bots.ts
```

Nowe testy sprawdzają zgodność kosztów na granicach terenów, reakcję na
zmianę pól i blokad, zachowanie danych o widoczności oraz wynik planowania
na dużej planszy. Dotychczasowe niepowodzenia testów wartości kart pozostają
poza zakresem tej optymalizacji.
