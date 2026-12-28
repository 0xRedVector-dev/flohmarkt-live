# Flohmarkt Live Scanner

Prywatna aplikacja dla jednego użytkownika, Python 3.10+. W katalogu projektu:

    python -m venv .venv
    source .venv/bin/activate
    python -m pip install -r requirements.txt
    cp .env.example .env

Windows PowerShell: zamiast source wpisz .\.venv\Scripts\Activate.ps1, zamiast cp można użyć Copy-Item. Ustaw VISION_API_KEY w .env (OpenRouter). Inny dostawca musi obsługiwać chat/completions, image_url data URI i json_object; zmień też VISION_URL i VISION_MODEL. Po zmianach zrestartuj serwer.

    python -m unittest -v
    uvicorn main:app

Wejdź na http://localhost:8000 na komputerze. Jeśli jedyna kamera identyfikuje się jako przednia, aplikacja ją odrzuci. Brak informacji facingMode w przeglądarce oznacza brak możliwości weryfikacji. Na telefonie localhost wskazuje na telefon, a nie komputer. Wymagany zaufany HTTPS. Przykład dla prywatnego Wi-Fi: zarezerwuj adres komputera w routerze, zainstaluj mkcert na komputerze, zastąp przykładowy adres rzeczywistym:

    mkcert -install
    mkcert -cert-file cert.pem -key-file key.pem 192.168.1.42
    mkcert -CAROOT

Na telefon przenieś bezpiecznie TYLKO rootCA.pem z wypisanego katalogu, nigdy klucza prywatnego. Zainstaluj certyfikat CA i włącz zaufanie (na iOS także w ustawieniach zaufania certyfikatów). Używaj wyłącznie własnego CA na własnych urządzeniach. Alternatywa: reverse proxy z publicznie zaufanym certyfikatem. Przed udostępnieniem poza localhost ustaw APP_TOKEN w .env, np. użyj wyniku polecenia:

    python -c "import secrets;print(secrets.token_urlsafe(32))"
    uvicorn main:app --host 0.0.0.0 --port 8000 --ssl-certfile cert.pem --ssl-keyfile key.pem

Ogranicz zaporą dostęp do telefonu. Otwórz https://192.168.1.42:8000 i wpisz APP_TOKEN (nie klucz Vision). W Chrome wybierz instalację, na iOS Safari: Udostępnij → Do ekranu początkowego. Publicznie nie wystawiaj niezabezpieczonej instancji: historia i limity są wspólne, brak izolacji kont. Dla publicznego serwera ustaw też limit ruchu i rozmiaru żądań na reverse proxy. Nie publikuj .env, bazy ani certyfikatów prywatnych.

LIVE sprawdza ruch co 240 ms, wymaga dwóch stabilnych porównań, odstęp wysyłki minimum 1,75 s. Dotknij obrazu, aby wymusić nowy skan również na pauzie. Pauza zatrzymuje analizę, przycisk zasilania zwalnia kamerę. Zmiana aplikacji zatrzymuje kamerę. Zoom zależy od urządzenia; zoom cyfrowy nie zwiększa szczegółowości. MAD ocenia ruch, nie gwarantuje ostrości. FPS zależy od telefonu i światła. Anulowanie nie cofa kosztu już przyjętego wywołania. Limit 8 s dotyczy osobno Vision i opcjonalnego uzupełnienia ceny. Otwarcie szczegółów przerywa trwające zapytanie. Nie fotografuj osób ani prywatnych danych. Klatki trafiają do dostawcy Vision, frazy do SerpApi jeśli aktywne; zasady retencji zależą od dostawców. Serwer lokalnie zachowuje w SQLite wyniki bez zdjęć do usunięcia z historii. Offline działa powłoka, analiza wymaga internetu i backendu.

SERPAPI_KEY jest opcjonalny. https://serpapi.com/ebay-search-api oznacza show_only=Sold jako przestarzałe. Integracja próbuje tego filtra, nie zakłada że działa. Wymaga sold_date, jednoznacznej ceny EUR, zgodności frazy i min. trzech różnych aukcji. Jeśli pole zniknęło lub filtr odrzucono, może zawsze pokazywać EST. AI. Nie używa aktywnych ofert. Po 15% z każdej strony zaokrąglone w dół; symetryczne przycięcie zmienia rozpiętość próby, nie samą medianę. Cache 6 godzin, brak danych 15 minut. LIVE oznacza źródło mediany, nie aktualność co do sekundy. Sprawdź datę pobrania. Dla zestawu wyszukiwana jest całość, osobno dostępne są linki. Przy pewności poniżej 60 lub werdykcie UWAGA_PODROBKA tylko AI. Ceny widoczne w wynikach nie gwarantują kwoty rozliczenia, identyczności wariantu ani stanu. Limit i zakresy stanu zawsze pochodzą z AI. Testy wykorzystują atrapy dostawców, nie testują działania sprzętu ani płatnych API.
