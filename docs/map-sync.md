# Synchronizacja mapy — 29.12.2026

Klient deklaruje obsługę protokołu `gameStateProtocol: 1` przy połączeniu
Socket.IO. Serwer publikuje stan gry jako `GameStateUpdate`: bieżące pola
GameState z `mapVersion`, z opcjonalnym polem `map`.

- Pierwsza aktualizacja po połączeniu/dołączeniu zawiera mapę widoczną dla
  odbiorcy. Mapę filtruje istniejąca serializePublicGameState, więc klient
  nie otrzymuje nieodkrytych terenów ani kosztów.
- Jeżeli publiczna mapa jest taka sama, następne aktualizacje pomijają `map`.
  Pozycje, karty, zasoby, smoki, sklep, klątwy i kolejność tur nadal są
  przesyłane jako pełny bieżący stan tych danych. Ich brak w nowym stanie
  nie utrzymuje wygasłych wartości ze starego stanu.
- Zmiana publicznej mapy (również widoczności, kosztu, blokady lub metadanych)
  zwiększa wersję i dołącza nową mapę. Na tym etapie nie ma łatek pojedynczych
  heksów: przy zmianie mapy jest przesyłana cała jej publiczna wersja.
- Klient stosuje aktualizację bez mapy tylko wtedy, gdy zgadza się identyfikator
  gry, pokój i wersja mapy. Przy braku zgodności żąda `game:sync`; serwer
  sprawdza powiązanie gracza z socketem i odpowiada pełnym stanem z mapą.
- Cache serwera jest osobny dla połączenia, resetowany przy dołączeniu,
  opuszczeniu i rozłączeniu. Nie trafia do bazy ani do zapisu GameState.
- Starsze klienty bez deklaracji protokołu dostają pełne GameState. Nowy
  klient również potrafi odebrać pełny stan od starszego serwera.

Porównanie map używa JSON publicznej mapy, co nadal wymaga jej przygotowania
na serwerze. Optymalizacja ogranicza transmisję, dekodowanie i ponowne
przeliczanie niezmienionej mapy przez klienta; nie usuwa całego kosztu
serializacji ani zapisu MongoDB.

## Weryfikacja

21 testów jednostkowych klienta i publikowania stanu przechodzi. Sprawdzają
pomijanie identycznej mapy, zmianę kosztów, blokad i widoczności, niezależność
odbiorców, wymuszoną synchronizację, zmianę gry i starszy protokół.
Build monorepo i ESLint plików zmienionych w tym etapie przechodzą.

Dodatkowy skrypt tworzy lokalne połączenia Socket.IO, korzysta z rzeczywistej
publikacji i odbioru stanu oraz rzeczywistego playCard. Sprawdza pierwszy stan,
aktualizację karty bez mapy, zmianę blokady, odpowiedź synchronizacji,
ponowne połączenie i starszy klient. Nie uruchamia MongoDB ani głównego
serwera z jego autoryzacją; odpowiedź synchronizacji obsługuje testowy handler.

```sh
npx tsx scripts/test-game-state-sync.ts
```

W lokalnym scenariuszu jednego gracza, bez mgły, na mapie 2604 pól:

| Pakiet JSON                     |   Rozmiar |
| ------------------------------- | --------: |
| Pierwszy stan z mapą            | 261 583 B |
| Stan po zagraniu karty bez mapy |   2 138 B |

Spadek rozmiaru: 99,2%. Są to rozmiary JSON przed kompresją i narzutem
protokołu, nie pomiar czasu całej akcji. Proporcja zależy od liczby graczy,
liczby kart i pozostałych danych rozgrywki.
