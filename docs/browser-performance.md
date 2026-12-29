# Wydajność mapy — 29.12.2026

Sprawdzenie lokalne w Chrome DevTools, Vite w trybie deweloperskim, bez
ograniczenia CPU i sieci. Scenariusz: mapa z generatora, seed `JUNGLE-92841`,
12 płatków, krawędź 9, 2604 pola, jeden gracz, bez mgły i smoków.
Komponent HexMap zamontowany osobno, ze stanem utworzonym przez createGameState.
Potwierdzenie ruchu zastąpiono lokalną aktualizacją pozycji, więc pomiar nie
obejmuje serwera, Socket.IO ani opóźnień sieciowych.

## Obserwacje

Przed poprawką każda klatka ruchu wywoływała setState w HexMap i ponownie
wykonywała renderowanie pól, ikon i kosztów przejść. W pojedynczej próbie
najdłuższy odstęp między klatkami wyniósł 83 ms. Po pierwszych poprawkach
wyniósł 71 ms. To próby orientacyjne, nie stabilny benchmark: skrócono też
animację z 500 do 320 ms. Nie stanowią dowodu stałych 60 FPS.

## Zmiany

- Klatki animacji pionka zmieniają wyłącznie transform jego grupy SVG.
  Stan React jest aktualizowany na granicach kroków. Zachowano potwierdzanie
  każdego ruchu i anulowanie ścieżki przy zmianie tury lub odmowie ruchu.
- Ruch ma łagodne przyspieszenie i hamowanie oraz delikatny podskok.
  Preferencja ograniczenia animacji pomija interpolację i podskok.
- Ikony terenów używają współdzielonych definicji SVG i elementów use.
  Identyfikatory definicji są osobne dla każdej instancji mapy.
- Dostępne pola mają stałą jasną obwódkę zamiast ciągłej animacji filtra.
  Pole pod kursorem otrzymuje osobne podświetlenie.
- Podstawowe koszty połączeń są obliczane razem z geometrią połączeń,
  zamiast przy każdym przesunięciu lub przybliżeniu widoku. Dynamiczne
  koszty wyjścia ze strefy smoka nadal uwzględniają bieżący stan gracza.

## Ograniczenia i dalsze sprawdzenia

Największa plansza nadal ma przycięcia. Warto osobno zmierzyć wersję produkcyjną,
przesuwanie oddalonej mapy oraz jednoczesny ruch smoków (ich animacja nadal
aktualizuje stan mapy co klatkę). Przy mocnym oddaleniu warto rozważyć poziomy
szczegółowości ikon i kosztów oraz ograniczenie liczby filtrów SVG.

Zapisano ślad wydajności dla bezczynnej planszy. Nie jest to ślad interakcji.
Próba zrzutu ekranu zakończyła się błędem narzędzia Page.captureScreenshot,
więc nie ukończono oceny wizualnej na podstawie obrazu.

Build klienta przechodzi. ESLint wskazuje sześć błędów hooków istniejących
również w wersji pliku z HEAD. Testy generatora przechodzą (37). Testy silnika:
104 przechodzą, 5 nie przechodzi z powodu rozbieżności oczekiwań dotyczących
wartości i cen kart z bieżącymi definicjami; pliki kart i silnika nie były zmieniane.
Testy serwera również wykazują rozbieżności wartości kart: dwa błędy w źródłowych
testach botMovement. Polecenie serwera zbiera dodatkowo testy z istniejącego
dist, przez co raportuje łącznie 9 błędów (w tym powtórzenia).
