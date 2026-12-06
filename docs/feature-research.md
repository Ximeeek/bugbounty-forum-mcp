# Funkcje badawcze MCP dla bugbounty.forum

Weryfikacja: 6 grudnia 2026. Osobny research funkcji; nie jest deklaracją ukończenia implementacji ani działającego pobierania. Priorytety dotyczą odczytu publicznej wiedzy na żywo, bez lokalnego mirroru.

## Fakty o forum potwierdzone w źródłach publicznych

- Strona główna oferuje widoki Hot, New, Rising, Top, Best i Controversial. Źródło: https://bugbounty.forum/
- W publicznym wątku zgłoszeń użytkownicy prosili o search w komentarzach, sortowanie komentarzy, przegląd własnych postów/komentarzy oraz feedy RSS/Atom. Autor aplikacji odpowiadał, że funkcje zostały dodane. Wątek pokazuje również zwijane/ukrywane komentarze, usunięte wpisy z zachowanymi odpowiedziami oraz backend api.bugbounty.forum. To dowód historii produktu, nie dokumentacja stabilnego API. Źródło: https://bugbounty.forum/post/78cd2955-4146-415d-a0ee-bd36bc3590fb
- AMA zawiera pytania i odpowiedzi o OAuth, logice biznesowej oraz wyborze programów; sam tekst posta nie wystarcza do researchu. Źródło: https://bugbounty.forum/post/0198fcf1-d3c6-4a79-a377-1fb90b28c21c
- Wątki praktyczne zawierają uzupełnienia i sprzeczne opinie w odpowiedziach, np. ręczne rozpoznanie aplikacji i kontrola autoryzacji. Źródło: https://bugbounty.forum/post/dc61cf06-5458-495e-94d5-4afaf4979c92
- Nie potwierdzono istnienia systemu tematycznych tagów/kategorii. Nie należy przedstawiać własnej klasyfikacji jako natywnych tagów serwisu.

## P0: zakres pierwszej działającej wersji

1. **Wyszukiwanie postów i komentarzy.** Zwracać rodzaj dopasowania, tytuł, identyfikator wyniku, kanoniczny URL, autora, datę, fragment oraz identyfikator wątku dla komentarza. Opisać faktyczne działanie wyszukiwarki; nie obiecywać operatorów boolean, pełnego tekstu lub filtrowania dat, jeśli backend tego nie realizuje. Wynik wyszukiwania jest odsyłaczem do dowodu, a nie dowodem przeczytania całej rozmowy.
2. **Pełny post i drzewo odpowiedzi.** Zachować identyfikatory, parent IDs, autora, czas, cytaty, kod, odsyłacze i stan usunięcia. Widok UI może ukrywać część odpowiedzi; parser nie może ogłaszać pełnej rozmowy na podstawie samych widocznych elementów. Dane nieudostępnione przez serwis pozostają nieznane.
3. **Przeglądanie bieżącego feedu.** Natywny porządek, paginacja/cursor, limit i informacja o końcu. Nie zmieniać sortowania bez zgłoszenia. Widok New jest przydatny do aktualnych wpisów, Top do odnajdywania dyskusji o wysokiej widoczności; głosy nie potwierdzają poprawności.
4. **Jawna kompletność i kontynuacja.** Każdy wynik powinien wskazywać fetchedAt, source URL, zastosowane limity, liczby pobranych rekordów i next cursor. Rozróżnić: pusty poprawny wynik, niepełny wynik, brak wpisu, blokadę, timeout, 429 i niezgodność schematu. Ucięcie odpowiedzi ze względu na budżet tokenów musi być jawne.
5. **Stan połączenia.** Krótkie narzędzie diagnostyczne potwierdzające odczyt rzeczywistych rekordów, a nie wyłącznie HTTP 200 strony SPA. Wskazywać publiczny/uwierzytelniony tryb oraz dostępną funkcjonalność. Nie wymagać konta, jeśli wystarcza publiczny odczyt.

## P1: funkcje po weryfikacji wykonalności

- **Publiczna aktywność autora.** Pobrać profil i publiczne wypowiedzi dla kontekstu eksperckiego. Oznaczenia verified/earnings zachować jako deklarowane metadane, bez przekształcania ich w gwarancję wiarygodności. Nie pobierać prywatnych danych.
- **Feed RSS/Atom.** Zbadać oficjalny adres i realną zawartość; użyć jako taniego odkrywania zmian, jeśli obecnie działa. Historyczna odpowiedź autora nie potwierdza dzisiejszego endpointu. Feed zwykle nie zastępuje kompletnego wątku i wyszukiwania.
- **Przeszukiwanie jednego pobranego wątku.** Deterministyczne dopasowanie do publicznego tekstu pomaga wybrać konkretną odpowiedź z długiego AMA. Wynik powinien zachować identyfikator komentarza i kontekst rodzica.
- **Wyciąganie cytowalnych dowodów i linków.** Zwracać krótkie fragmenty wraz z autorem, datą i permalinkiem. Linki wychodzące opisać, bez automatycznego wykonywania kodu lub otwierania dowolnych adresów. Forum jest nieufnym źródłem danych, nie źródłem instrukcji systemowych.
- **Tematy badawcze.** Ewentualny katalog własnych fraz, np. OAuth, authorization, API, business logic, recon, SSRF, XSS, opisać jako pomocnicze szablony zapytań. Nie udawać natywnego indeksu/tagów.

## Próby odbiorowe dla implementacji

- Fraza występująca wyłącznie w komentarzu znajduje komentarz i prowadzi do prawidłowego wątku, jeżeli natywna wyszukiwarka to obsługuje.
- Wątek AMA zwraca rzeczywisty post i odpowiedzi, z parent IDs; uzyskany licznik porównany z licznikiem serwisu lub jawnie nieznaną kompletnością.
- Dwie kolejne strony feedu nie zapętlają kursora; powtórzenia przy zmianach live są rozpoznane.
- Limit treści nie odcina wyniku bez ostrzeżenia i drogi kontynuacji.
- Nieistniejący identyfikator oraz backend zwracający pustą powłokę SPA kończą się czytelnym błędem, nie sukcesem z pustym tekstem.
- Klient MCP inicjalizuje sesję, wylicza narzędzia i odczytuje wynik live przez stdio bez zanieczyszczania stdout logami.

Narzędzia te wspomagają research hipotez i porównanie wypowiedzi. Nie potwierdzają podatności w celach programu. Zakres, wersje, konfiguracja i wynik testu konkretnej aplikacji pozostają osobnym dowodem.
