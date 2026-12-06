# Weryfikacja MCP — 6 grudnia 2026

Środowisko: Windows, Node.js v24.18.1, npm 11.16.0. Weryfikacja dotyczy lokalnego projektu i publicznego backendu dostępnego w chwili testu.

## Wynik końcowy

- `npm run check`: zakończone poprawnie.
- `npm test`: **80/80 testów**, bez pominięć. Obejmuje transport, cache, schematy, normalizację, limity, drzewa komentarzy, wyszukiwanie, ankiety i rzeczywisty protokół stdio w testach offline.
- `npm run build`: zakończone poprawnie.
- `npm run test:live -- --record`: **16/16 kontroli**, rzeczywisty proces serwera i klient SDK MCP po stdio, bez mockowania odpowiedzi forum.
- `npm audit --omit=dev --json`: 0 zgłoszonych podatności w zależnościach produkcyjnych w chwili sprawdzenia; nie jest to gwarancja braku błędów.

## Dowód działania live

Test wywołał wszystkie 12 zarejestrowanych narzędzi oraz zasób i prompt. Odczytano dwie różne strony feedu i aktywności autora, wyniki wyszukiwania postów/komentarzy oraz kontynuację komentarzy z cache. AMA zwróciło 40 widocznych odpowiedzi i jeden tombstone, z zachowaną relacją rodzic/dziecko i zgodnym licznikiem. Odczytano również ankietę z dwiema opcjami i publicznymi głosami oraz 20 natywnych flairów. Ekstrakcja referencji zwróciła dwa odsyłacze; ten wątek nie miał ogrodzonych bloków kodu. Ekstrakcja bloków kodu ma odrębne testy offline.

[Szczegółowy wynik live z czasem wykonania i identyfikatorami źródeł](live-validation-2026-12-06.json). Zapis obejmuje metadane prób, nie lokalny mirror treści forum.

## Przegląd i testy regresji

Niezależny przegląd zakończono poprawkami zachowania niżej ocenianych wyników/paginacji, rygoru schematu postów, odsyłaczy z apostrofami/nawiasami oraz współdzielonego cooldownu po 503 Retry-After. Testy obejmują także osierocone odpowiedzi, rozróżnienie usuniętych i widocznych komentarzy, agregację ucięcia tekstu oraz redakcję usuniętej treści.

Ograniczenia są jawne: backend aplikacji nie jest wersjonowanym API integratorskim, nie ustalono gwarantowanej kwoty żądań, wyszukiwanie komentarzy nie ma działającej paginacji backendowej, a odczyt posta i komentarzy nie jest atomowym snapshotem.

## Podłączenie

Gotowy plik: [mcp.example.json](../mcp.example.json). Wskazuje zbudowany `dist/cli.js` przez bezpośrednie uruchomienie Node. Serwer został sprawdzony przez klienta MCP; globalna konfiguracja konkretnej aplikacji nie była zmieniana.
