# Wygląd formularzy — wzór do ujednolicenia stron

Ten plik jest aktualnym standardem pól, selectów, przycisków i kart. Wzorzec pochodzi ze strony **Nowa faktura** (`frontend/src/pages/InvoiceManualPage.tsx`). Klasy pól są w `frontend/src/index.css`.

Przy rozbieżności z `design.md.md` albo ze starszym opisem kapsułek w `frontend/CLAUDE.md` **wygrywa ten plik**.

Użytkownik ma często 50+ lat i pracuje na telefonie. Tekst ma być czytelny jak reszta interfejsu, nie powiększony „pod niedowidzących”. Kontrast jest ważniejszy niż wysokość pola.

---

## Kolory

| Rola | Wartość |
|---|---|
| Tło strony | `#F2F2F7` (`--background`) |
| Karta na stronie | biała, `border-slate-200`, bez cienia |
| Warstwa nad stroną | biała, `shadow-apple-md` |
| Primary | `#5856D6` |
| Wypełnienie pola | białe |
| Ramka pola | `#D4D2EE` |
| Tekst w polu | `text-slate-900`, zwykła grubość |
| Placeholder | `text-slate-500` |
| Etykieta nad polem | `text-sm font-medium text-slate-800` |
| Focus | tło białe, ramka `primary`, pierścień `ring-2 ring-primary/30` |

Fiolet `#5856D6` zostaje na numerze dokumentu, zaznaczonym presecie i ramce pola po kliknięciu. Etykieta, placeholder i nagłówek kolumny zostają szare.

Nie używaj na polach szarego wypełnienia `#F2F2F7`, ramki `#AEAEB2`, `bg-slate-50`, `border-slate-200`, szarego insetu ani półprzezroczystego szkła. Nie maluj etykiet, podpowiedzi ani nagłówków kolumn kolorem primary.

---

## Powierzchnie

Karta, która leży na stronie, jest płaska. Od tła oddziela ją biała powierzchnia i cienka ramka. Cień dostaje tylko to, co otwiera się nad stroną.

| Co | Wygląd |
|---|---|
| Karta, filtr, tabela, podsumowanie | `rounded-2xl border border-slate-200 bg-white md:rounded-3xl` |
| Przycisk na stronie | bez cienia, `rounded-2xl` |
| Menu, okno, dolny panel, lista rozwijana | biała powierzchnia i `shadow-apple-md` |

`shadow-apple-sm` nie kładź na kartach. Token zostaje w konfiguracji, nowe karty go nie używają.

```tsx
<section className="rounded-2xl border border-slate-200 bg-white md:rounded-3xl">
```

Karty jedna pod drugą, `gap-3`. Nie układaj płatności i podsumowania obok siebie.

## Tabela

Karta tabeli jest biała, jak inne karty. Nagłówek kolumn też jest biały. Od wierszy oddziela go `border-b border-slate-200`.

Podpisy kolumn: `text-xs font-semibold uppercase tracking-wide text-slate-500`. To jedyne miejsce z wersalikami. Tytuły, etykiety i podpisy zostają zwykłą wielkością.

Krój ekranu jest jeden: SF Pro Text, ustawiony na `body` w `frontend/src/index.css`. SF Pro Display przy 14 px wygląda jak pogrubienie, więc tekst interfejsu go nie używa. W UI nie używaj `font-mono` — numer, kod i NIP zostają w SF Pro Text, z `tabular-nums`. Wydruki (faktura, WZ, etykieta) mają własny krój papieru.

Typografia wiersza jest jedna. Rozmiar `text-sm` (14 px), krój SF Pro Text.

| Co w wierszu | Grubość | Kolor |
|---|---|---|
| Numer dokumentu | `font-semibold` | `text-primary` |
| Klient, opis | `font-normal` | `text-slate-600` |
| Data, liczba dni | `font-normal` | `text-slate-500` albo kolor stanu, bez `font-medium` |
| Kwota | `font-semibold` | `text-slate-900` |
| Status słowem | `font-medium` | kolor stanu |

Pogrubione są tylko numer i kwota. Reszta wiersza zostaje zwykłą grubością.

Wiersz tabeli ma jeden rytm na liście i w raportach:

- Strzałka rozwijania jest w pierwszej kolumnie, z lewej. Wskazuje w dół i obraca się o 180°, gdy wiersz jest otwarty. W bok zostaje tylko przy przejściu na inną stronę.
- Numer dokumentu to link `text-sm font-semibold text-primary`.
- Daty: `text-sm text-slate-500`, format polski, np. „24 lip 2026”.
- Kwota: do prawej, `text-sm font-semibold tabular-nums text-slate-900`.
- Status słowem: `text-sm font-medium` w kolorze stanu (zielony, bursztynowy, czerwony). Nie drugi styl obok, raz pigułka, raz szary tekst.
- Odstęp komórki: `px-3 py-3`. Linia wiersza: `border-slate-100`.

Klasy: `reportRowClass`, `reportTdClass`, `reportTdMutedClass`, `reportTdMoneyClass`, `reportLinkClass`, `ReportExpandIcon` w `frontend/src/lib/reportSurface.tsx`.

## Listy i raporty

Wzorzec wizualny to lista faktur (`frontend/src/pages/InvoicesPage.tsx`). Strony `/reports` biorą te same klasy z `frontend/src/lib/reportSurface.tsx`.

```tsx
<ReportShell>
  <h1 className="text-xl font-bold tracking-tight text-slate-900">Niezapłacone faktury</h1>
  <p className="text-xs text-slate-500">Jedna linia pod tytułem, gdy jest potrzebna</p>
</ReportShell>
```

| Element | Ustalenie |
|---|---|
| Tło | `#F2F2F7` na całą szerokość strony, treść `max-w-7xl`, odstęp kart `gap-3` |
| Tytuł strony | `text-xl font-bold tracking-tight text-slate-900` |
| Podtytuł | `text-xs text-slate-500` |
| Karta | biała, `rounded-2xl md:rounded-3xl`, `border-slate-200`, bez cienia. Komponent `Card` ma własny cień — na raporcie nadpisz `shadow-none` i dodaj ramkę |
| Tytuł karty | `text-sm font-semibold text-slate-900` |
| Nagłówek tabeli | biały, linia `border-b border-slate-200`, podpisy `text-xs font-semibold uppercase tracking-wide text-slate-500` |
| Przycisk na stronie | `rounded-2xl`, bez cienia. Drugorzędny: biały, `border-slate-200`, `text-sm font-medium text-slate-700` |
| Preset okresu | `rounded-2xl`, nie kapsułka. Zaznaczony: `bg-primary text-primary-foreground` |
| Data i select | `date-pill`, `select-pill`. Etykieta nad polem: `text-sm font-medium text-slate-800` |
| Karta statusu | pastel i ramka ze sekcji „Karta statusu”. `rounded-2xl`, bez cienia |
| Lista nad stroną | `shadow-apple-md` |

## Karta statusu

Kolorowa karta z liczbą albo ostrzeżeniem: kafelki na liście faktur, przedziały niezapłaconych, alert magazynu, podsumowanie salda, kafelki na pulpicie. To nie jest plakietka, podświetlenie wiersza tabeli ani czerwony pasek błędu.

Kształt: `rounded-2xl`, bez cienia. Tło zostaje pastelowe. Ramka jest w tym samym kolorze, w środkowym nasyceniu: mocniejsza niż `border-*-200`, łagodniejsza niż ciemna obwódka.

| Kolor | Tło | Ramka | Klasa |
|---|---|---|---|
| Złoto | `#FFFBEB` | `#F3D072` | `statusGoldClass` |
| Zieleń | `#F0FDF4` | `#A5E1BD` | `statusGreenClass` |
| Czerwień | `#FEF2F2` | `#F2B6B6` | `statusRedClass` |
| Pomarańcz | `#FFF7ED` | `#FDBA74` | `statusOrangeClass` |
| Fiolet | `#FAF5FF` | `#D8B4FE` | `statusPurpleClass` |

Klasy są w `frontend/src/lib/reportSurface.tsx`. Przedział „ponad 90 dni” zostaje o stopień mocniejszy (`#E7A3A3` i ciemniejsze tło), żeby odróżniał się od zwykłej czerwieni. Zaznaczona karta dostaje mocniejszy obrys w kolorze akcentu. Na spoczynku ramka zostaje w kolorze z tabeli.

---

## Tytuły, podtytuły, ikony

Każdy poziom ma jeden wygląd. Tytuł sekcji nie może wyglądać jak etykieta pola.

| Poziom | Klasy | Kiedy |
|---|---|---|
| Tytuł strony | `text-base font-bold tracking-tight text-slate-900 md:text-xl` | Nazwa ekranu, np. „Ręcznie — Nowa Faktura” |
| Podtytuł strony | `text-xs text-slate-500` | Jedna linia pod tytułem strony |
| Tytuł sekcji | ikona w kwadracie + `text-sm font-semibold text-slate-900` | „Klient”, „Numer faktury”, „Płatność i dostawa”, nagłówek akordeonu |
| Podtytuł sekcji | `text-xs text-slate-500`, zaraz pod tytułem | Krótkie wyjaśnienie, np. że sekcja nie jest wymagana |
| Etykieta pola | `mb-1.5 block text-sm font-medium text-slate-800` | Nad inputem, selectem i datą. Bez ikony |
| Podpowiedź pod polem | `mt-1.5 text-xs text-slate-500` | „Nadany automatycznie”, „Zastąpi datę terminu w KSeF” |
| Ważna wartość | `text-base font-semibold text-primary` na `rounded-lg bg-primary/10 px-2.5 py-1` | Numer faktury. To nie jest pole |

Nie używaj `text-[10px]`, `text-[11px]`, `uppercase` ani `tracking-wider` w tytułach i podpisach. Wersaliki są tylko w nagłówku kolumn tabeli. Nie rób tytułu sekcji stylem etykiety (`font-medium text-slate-800` bez ikony).

### Tytuł sekcji

Każda karta i każdy akordeon zaczyna się tak samo: ikona, obok tytuł. Odstęp `gap-2.5`.

```tsx
<div className="flex items-center gap-2.5">
  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden>
    {/* inline SVG, h-4 w-4, fill none, stroke currentColor, strokeWidth 1.8 */}
  </span>
  <h2 className="text-sm font-semibold text-slate-900">Numer faktury</h2>
</div>
```

Ikona jest lokalnym SVG. Nie dodawaj `lucide-react` tylko po to, żeby mieć ikonę. Kwadrat jest zawsze `h-7 w-7 rounded-lg bg-primary/10 text-primary`. Samo `h-4 w-4 text-primary` przy tytule, bez kwadratu, jest za słabe.

Podtytuł sekcji stoi pod tytułem, w tej samej kolumnie co tekst, nie pod ikoną:

```tsx
<div className="flex items-center gap-2.5">
  <span className="...ikonowy kwadrat..." />
  <div>
    <h2 className="text-sm font-semibold text-slate-900">Dodatkowe opcje</h2>
    <p className="text-xs text-slate-500">Nie są wymagane do wystawienia faktury</p>
  </div>
</div>
```

### Etykieta i podpowiedź

Etykieta jest nad polem i nie ma ikony. Podpowiedź jest pod polem, nie w jednej linii z etykietą.

```tsx
<label className="mb-1.5 block text-sm font-medium text-slate-800">Opis terminu płatności</label>
<input className="field-ios w-full" />
<p className="mt-1.5 text-xs text-slate-500">Zastąpi datę terminu w KSeF</p>
```

### Ważna wartość, która nie jest polem

Numer faktury zostaje tekstem. Pole pojawia się dopiero po kliknięciu ołówka obok.

```tsx
<span className="truncate rounded-lg bg-primary/10 px-2.5 py-1 text-base font-semibold tracking-tight text-primary">
  FV/2026/0166
</span>
<button type="button" aria-label="Zmień numer faktury" className="flex h-8 w-8 items-center justify-center rounded-lg text-primary hover:bg-primary/10">
  {/* ołówek */}
</button>
```

Ołówek jest w kolorze primary i widać go od razu. Nie chowaj go do hovera.

---

## Pola, selecty, daty

Wspólne klasy. Nie składaj wyglądu pola z gołych klas Tailwinda na każdej stronie.

| Klasa | Kiedy |
|---|---|
| `field-ios` | Zwykłe pole na szerokość karty |
| `field-ios-tall` | Textarea (`py-2.5`) |
| `field-ios-sm` | Małe pole w wierszu pozycji (cena) |
| `select-pill` | Select. Nazwa została, kształt to pole, nie kapsułka |
| `date-pill` | Data. Ten sam kształt co select |

Wygląd:

- wysokość około 36 px: `py-2`, `text-sm`, `leading-5`
- `rounded-lg`, nie `rounded-full` i nie `rounded-xl`
- białe tło, ramka `#D4D2EE`, tekst `text-slate-900` zwykłą grubością, placeholder `text-slate-500`
- bez `min-h-11` — 44 px to wysokość wiersza listy, nie pola tekstowego
- bez cienia w środku pola
- tekst `text-sm`. Nie podnoś go do 17 px i nie pogrubiaj go w polu

Na formularzu, gdzie użytkownik uzupełnia dane (ustawienia, dane firmy, podobne karty), puste i wypełnione pole muszą wyglądać inaczej. Placeholder zostaje `text-slate-500`, jaśniejszy znika na białym tle.

| Stan | Wygląd |
|---|---|
| Puste | białe tło, ramka przerywana `border-dashed border-[#D4D2EE]`, placeholder `placeholder:text-slate-500` |
| Wypełnione | białe tło, ramka ciągła `border-solid border-[#D4D2EE]`, tekst `text-slate-900` |
| Focus | białe tło, ramka primary, `ring-2 ring-primary/30` |

Klasy dokładaj na `field-ios` / `field-ios-tall`. Nie zmieniaj bazowego CSS pola.

```tsx
function fieldStateCls(value: string | undefined) {
  const filled = Boolean(value?.trim());
  return filled
    ? 'border-solid border-[#D4D2EE] bg-white'
    : 'border-dashed border-[#D4D2EE] bg-white placeholder:text-slate-500';
}

<input className={cn('field-ios w-full', fieldStateCls(value))} />
```

Nie stosuj tego na wyszukiwarce listy, filtrze daty raportu ani cenie w wierszu pozycji. Tam pole zostaje zwykłe `field-ios`, `date-pill` albo `field-ios-sm`. Wyjątek: data w nagłówku listy, w jednym wierszu z pigułkami, bierze kształt z sekcji „Nagłówek listy z filtrami”.

Etykieta stoi **nad** polem, z `mb-1.5`. Nie rozciągaj krótkiego pola na całą szerokość karty i nie dawaj etykiety po lewej, a pola po prawej, jeśli między nimi zostaje pusta dziura.

```tsx
<label className="block">
  <span className="mb-1.5 block text-sm font-medium text-slate-800">Metoda płatności</span>
  <div className="relative">
    <select className="select-pill w-full">...</select>
    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-500">
      {/* chevron h-4 w-4 */}
    </span>
  </div>
</label>
```

Data sprzedaży i podobne pary: select o naturalnej szerokości (`sm:w-56`) obok daty (`sm:w-52`). Dwa pola „od–do” nie rozciągają się na resztę wiersza.

Pole z ikoną szukania: `field-ios pl-9`, ikona `absolute left-3`.

Lista podpowiedzi **nie otwiera się sama** przy wejściu na stronę. `autoFocus` może zostać. Lista po kliknięciu w pole albo po wpisaniu tekstu.

---

## Przyciski

Tekst przycisku: `text-sm font-semibold`. Kształt: `rounded-2xl`.

| Rola | Klasy |
|---|---|
| Główna akcja | `bg-primary text-primary-foreground hover:bg-primary/90` plus `px-5 py-2.5` |
| Drugorzędna | `border border-primary/50 text-primary hover:bg-primary/5` plus `px-4 py-2.5` |
| Cofnij | `border border-border text-foreground hover:bg-muted` plus `px-4 py-2.5` |
| Wyłączony | `cursor-not-allowed bg-muted text-muted-foreground` |
| Usuń wiersz | `h-8 w-8 rounded-lg bg-destructive/10 text-destructive` |
| Krok ilości | minus na białym z ramką `#AEAEB2`; plus `bg-primary text-white`, ok. 28–32 px |

Pasek akcji na dole formularza zostaje na dole ekranu (nad dolną nawigacją na telefonie). W tym pasku jest tylko kwota brutto i przyciski. Rozbicie netto / VAT / słownie zostaje w karcie podsumowania, nie powtarza się na dole.

---

## Wiersz pozycji

```tsx
<div className="rounded-xl border border-[#AEAEB2] bg-[#F2F2F7] p-3">
```

- nazwa: `text-sm font-semibold text-slate-900`
- SKU i magazyn: `text-xs text-slate-600`
- cena: `field-ios-sm bg-white`, wyrównana do prawej
- VAT: biała plakietka albo `select-pill bg-white`, tekst `text-sm`
- kwota pozycji: `text-sm font-semibold tabular-nums text-slate-900`
- netto pod kwotą: `text-xs text-slate-600`

Nie stawiaj białego wiersza na białej karcie bez ramki.

---

## Podsumowanie kwoty

W jednej karcie, pełna szerokość:

- wiersze netto i VAT: etykieta `text-sm text-slate-500`, kwota `text-sm font-medium tabular-nums`
- pas „Do zapłaty”: `bg-primary/5`, kwota `text-3xl font-bold text-primary`
- pod spodem zdanie „Słownie: …” w `text-sm text-slate-600`

Bez zielonej kropki i bez statusu „poprawne przeliczenie”. Użytkownik ma widzieć, ile zapłacić, i jak kwota brzmi na fakturze.

---

## Sekcje opcjonalne

Pola, bez których da się wystawić dokument, siedzą w **jednej** białej karcie. Startują zwinięte, także puste konto bankowe.

- podpis pod tytułem: `text-xs text-slate-500`, np. „Nie są wymagane do wystawienia faktury”
- nagłówek akordeonu jak nagłówek sekcji: ikona w `h-7 w-7 rounded-lg bg-primary/10`, tytuł `text-sm font-semibold text-slate-900`
- otwarta treść na białym tle, `gap-4`, etykieta nad polem na pełną szerokość — tak jak karta płatności
- między akordeonami linia `border-slate-200`, nie szare pudło w środku karty
- po prawej, gdy zwinięte i coś jest ustawione: badge `rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary`
- chevron `h-4 w-4 text-slate-400`, obrót 180° gdy otwarte

Nie wkładaj accordionów w szare pudło `#E9EAED` ani karty w kartę.

---

## Nagłówek listy z filtrami

Wzorzec pochodzi z widoku „Wszystkie otwarte” (`frontend/src/pages/OrdersPage.tsx`). Formularz zostaje przy `field-ios`, `select-pill` i `date-pill`. Ta sekcja jest tylko dla listy, którą użytkownik przegląda i zawęża.

Kolejność jest jedna, od góry: przełącznik widoku, ciche linki, tytuł, karta filtrów. W karcie też jedno pod drugim: grupowanie, pigułki statusu, zakres dat. Nie ustawiaj grupowania, statusów i dat w kolumnach obok siebie. Na laptopie kolumna listy może urosnąć do `max-w-3xl lg:max-w-6xl`, gdy filtrów jest więcej. Pasek podsumowania na dole bierze tę samą szerokość. Telefon zostaje przy `max-w-3xl`.

### Przełącznik widoku

Dwa tryby tej samej strony, na przykład „Widok dzienny” i „Wszystkie otwarte”. Biała kapsuła `rounded-2xl border border-slate-200 bg-white p-1`. Zaznaczony: `rounded-xl bg-primary text-white`. Spoczynkowy: `text-slate-600`.

Na telefonie przełącznik jest na całą szerokość i wyższy (`flex-1 py-2.5`), żeby od razu było widać, który widok jest włączony. Od `md` jest krótki i wyrównany do lewej (`md:inline-flex md:w-auto md:py-1.5`).

### Cichy link akcji

Skrót do tworzenia, na przykład „Zleć produkcję” i „Nowe zamówienie”, stoi nad tytułem, do prawej. To nie jest pigułka i nie ma tła. Ikona `h-4 w-4` i tekst `text-sm font-medium`, kolor akcji (`text-orange-800` albo `text-primary`), hover `underline`. Na telefonie krótka nazwa, od `lg` pełna.

### Tytuł, podtytuł, szukanie

Tytuł: `text-xl font-bold tracking-tight text-slate-900`. Podtytuł: `text-xs text-slate-500`, jedna linia. Na telefonie długie zdanie o zakresie listy chowa się pod przyciskiem „i” obok tytułu (`h-5 w-5 rounded-full border border-slate-300`). Liczba, która i tak jest na filtrze, nie powtarza się w tym zdaniu. Gdy liczba stoi przy nazwie filtra, jest `text-primary`.

Szukanie to lupa `h-9 w-9 rounded-full`, po prawej stronie tytułu. Kliknięcie otwiera `field-ios` z ikoną. Zamknięcie czyści wpisane hasło. Nie stawiaj pola szukania na dole listy.

### Grupowanie, które zmienia widok

Gdy przełącznik decyduje, po jakiej dacie widać listę, dostaje własny pas na górze karty: `border-b border-primary/15 bg-primary/5`. Tytuł jak tytuł sekcji: ikona w kwadracie i `text-sm font-semibold text-slate-900`, na przykład „Grupuj po dacie:”.

Segmenty są kapsułą, nie rzędem osobnych pigułek:

```tsx
<div className="grid grid-cols-2 gap-1 rounded-full border-2 border-primary bg-slate-200 p-1 md:inline-grid md:w-auto">
  <button type="button" className="rounded-full bg-white px-3 py-2 text-sm font-medium text-slate-900 shadow-sm">
    Dostawy
  </button>
  <button type="button" className="rounded-full px-3 py-2 text-sm font-medium text-slate-700">
    Produkcji
  </button>
</div>
```

Niebieska obwódka `border-2 border-primary` jest tylko na tym przełączniku. `shadow-sm` jest tylko na zaznaczonym segmencie, nie na karcie. Podpisy są krótkie. Na telefonie segmenty dzielą szerokość karty, od `md` kapsuła jest krótka.

### Pigułki statusu

Filtr z liczbą jest półokrągły, `rounded-2xl`, nie kapsuła. Tekst w jednej linii: `whitespace-nowrap shrink-0`.

| Stan | Klasy |
|---|---|
| Zaznaczony | `border-primary bg-primary text-white` |
| Spoczynkowy | `border-slate-200 bg-white text-slate-700` |
| Liczba | `rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums`; na zaznaczonym `bg-white/20 text-white`, obok `bg-slate-100 text-slate-600` |

Od `md` pigułki stoją w jednym rzędzie i mogą zawinąć się całe, nigdy w połowie napisu. Na telefonie zamiast rzędu jest lista „Pokaż”: zamknięta wygląda jak `select-pill`, otwarta pokazuje białe menu z nazwą i liczbą w `text-primary`. Nie używaj natywnego selecta z `text-transparent`, bo opcje w rozwijanej liście znikają.

### Zakres dat pod pigułkami

Zakres jest pod pigułkami, oddzielony cienką linią `border-t border-slate-200`. „Od” i „Do” stoją w jednym wierszu, etykieta obok pola, nie kolumną nad nim. Od `lg` pola są od razu widoczne. Poniżej `lg` zakres jest akordeonem: nagłówek „Zakres dat” i chevron obrócony o 180°, gdy otwarty.

Pole daty w tym wierszu bierze kształt pigułki, nie szarego `date-pill`:

```tsx
const dateFieldClass = 'cursor-pointer rounded-2xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-normal text-slate-900 shadow-none [color-scheme:light] focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30';
```

Na formularzu data zostaje `date-pill`. Szare tło `#F2F2F7` i kanciaste `rounded-lg` nie stoją obok pigułek listy.

### Widok dzienny

Ten sam nagłówek. Zamiast zakresu dat jest pole „Szukaj”, bo lista jest po kliencie i zostaje widoczna także na telefonie. Data dnia stoi w pasie na górze karty, w niebieskiej obwódce, bo od niej zależy lista. Kafelki klientów nie zmieniają się. Na telefonie pigułki statusu chowają się w listę „Pokaż”. To nie jest natywny select z przezroczystym tekstem, bo wtedy opcje znikają. Zdanie pod tytułem chowa się pod „i”.

Ten sam układ, bez przełącznika daty, jest na liście klientów: ciche linki „Importuj” i „Nowy klient”, pigułki albo lista „Pokaż”, a pod cienką linią szukanie. Lista otwiera się nad treścią, nie jest obcinana przez kartę.

---

## Strzałki

Są trzy rodzaje. Nie mieszaj ich.

| Rodzaj | Gdzie | Wygląd |
|---|---|---|
| Wstecz | Obok tytułu strony, z lewej | Szare koło bez cienia. Wskazuje w lewo |
| Rozwijanie wiersza | Pierwsza kolumna tabeli | Mała, szara, wskazuje w dół. Otwarty wiersz obraca ją o 180° |
| Akordeon | Po prawej w nagłówku karty | Mała, szara, wskazuje w dół. Otwarta sekcja obraca ją o 180° |

### Wstecz

Koło jest płaskie: `bg-slate-100`, hover `bg-slate-200`. Bez `shadow-soft` i bez cienia karty. Wzór jest na fakturze ręcznej i na danych firmy. Lista klientów ma jeszcze stary cień — nie kopiuj go.

```tsx
<button
  type="button"
  onClick={() => navigate(-1)}
  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-700 hover:bg-slate-200 md:h-10 md:w-10"
  aria-label="Wróć"
>
  <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth={2.5}>
    <path d="M15 19l-7-7 7-7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
</button>
```

Tytuł stoi obok, w `flex items-center gap-3`. Strzałka wraca do poprzedniej strony.

### Rozwijanie wiersza (tabela)

Użyj `ReportExpandIcon` z `frontend/src/lib/reportSurface.tsx`. Ikona `h-4 w-4 text-slate-500`, ścieżka w dół, `rotate-180` gdy wiersz jest otwarty. Kliknięcie strzałki albo wiersza otwiera szczegóły. Na liście faktur checkbox zaznaczenia, gdy tryb wyboru jest włączony, stoi przed strzałką.

Strzałka jest w **pierwszej kolumnie, z lewej**. Nie przenoś jej na prawą stronę tabeli.

```tsx
// w pierwszej komórce <td> wiersza tabeli:
<td className="w-8 pl-3 pr-1">
  <button onClick={() => toggle(id)} className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100">
    <ReportExpandIcon open={open} />
  </button>
</td>
```

### Rozwijanie karty (lista kart)

Gdy wiersze są kartami (nie tabelą), rozwijanie dochodzi jako dodatkowy przycisk po **prawej** stronie karty, obok ceny/licznika. Kliknięcie środka karty nadal nawiguje do szczegółów.

Strzałka wskazuje **w dół**, jak akordeon. W bok oznaczałaby przejście na inną stronę. Otwarta karta obraca ją o 180°.

```tsx
<div className="flex items-center gap-3 px-4 py-3">
  {/* klik środka → szczegóły */}
  <button className="min-w-0 flex-1 text-left" onClick={() => navigate(id)}>
    ...treść...
  </button>
  {/* prawa strona: cena/licznik */}
  <div className="shrink-0 text-right">...</div>
  {/* strzałka rozwijania — na końcu, po prawej, w dół */}
  {hasItems && (
    <button onClick={() => toggle(id)} aria-expanded={open}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100">
      <svg className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
        <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  )}
</div>
```

### Akordeon (nagłówek karty/sekcji)

Chevron `h-4 w-4 text-slate-400`, ścieżka w dół (`M6 9l6 6 6-6`), `rotate-180` gdy sekcja jest otwarta. Bez koła. Stoi po **prawej** stronie nagłówka.

```tsx
<svg viewBox="0 0 24 24" fill="none"
  className={cn('h-4 w-4 shrink-0 text-slate-400 transition-transform', open && 'rotate-180')}
  stroke="currentColor" strokeWidth={2}>
  <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
</svg>
```

Nie używaj `rotate-90` dla akordeonu ani dla rozwijania wiersza. Strzałka w bok oznacza przejście na inną stronę.

---

## Nagłówek strony formularza

Tytuł strony (np. „Ręcznie — Nowa Faktura”) **przewija się razem z formularzem**. Nie przyklejaj go do góry ekranu: zasłania wtedy karty.

Pasek z przyciskami zostaje na dole. Na telefonie kończy się nad dolnym menu (`83px`). Na desktopie zaczyna się za bocznym menu (`left-64`, szerokość `w-64`).

Nie dawaj animacji wejścia strony z `transform`. Przesunięcie łapie `position: fixed` i pasek jedzie ze scrollem.

---

## Czego nie przenosić

- kapsułek `rounded-full` i szarego insetu na inputach
- szarego wypełnienia `#F2F2F7` i ramki `#AEAEB2` na polach
- fioletu na etykiecie, placeholderze i nagłówku kolumny
- pól dwa razy wyższych niż tytuł sekcji
- tekstu w polu większego niż `text-sm`
- etykiety po lewej i krótkiego pola po prawej
- dwóch kolumn „płatność obok podsumowania”
- drugiego pełnego podsumowania w stopce
- listy klientów otwartej od razu po wejściu
- przyklejonego tytułu, który przecina kartę
- koloru primary innego niż `#5856D6`
- tytułu sekcji bez ikony w kwadracie albo w stylu etykiety pola
- podpisów w `text-[10px]` i `text-[11px]`
- cienia na karcie leżącej na stronie (`shadow-apple-sm`, `shadow-sm`)
- cienia na strzałce wstecz (`shadow-soft`, cień koła na liście klientów)
- numeru dokumentu schowanego w polu tekstowym, skoro da się go pokazać jako wartość i edytować ołówkiem
- szarego `date-pill` obok pigułek filtra listy
- jednego ściśniętego wiersza, w którym pigułka łamie napis, żeby zmieścić daty

---

## Jak poprawić kolejną stronę

1. Tło strony zostaw `#F2F2F7`. Sekcje zamień na płaskie białe karty `rounded-2xl` / `md:rounded-3xl`, `border-slate-200`, `gap-3`. Cień `shadow-apple-md` tylko na menu, oknie i liście rozwijanej. Nagłówek tabeli biały, podpisy kolumn wersalikami `text-xs`. Lista i raport: klasy z `frontend/src/lib/reportSurface.tsx`.
2. Tytuł sekcji: ikona w kwadracie `h-7 w-7 bg-primary/10` i `text-sm font-semibold text-slate-900`. Etykieta pola zostaje `text-sm font-medium text-slate-800`, bez ikony.
3. Input, select i datę przełącz na `field-ios`, `select-pill`, `date-pill`: białe tło, ramka `#D4D2EE`, tekst `text-slate-900` zwykłą grubością, placeholder `text-slate-500`. Etykieta nad polem zostaje szara, `text-sm font-medium text-slate-800`. Podpowiedź pod polem: `text-xs text-slate-500`. Na formularzu danych puste pole ma przerywaną ramkę `#D4D2EE`, wypełnione ciągłą. Fiolet tylko na numerze dokumentu, zaznaczonym presecie i ramce po kliknięciu.
4. Przyciski główne i drugorzędne ustaw jak w tabeli wyżej.
5. Opcje, bez których zapis się uda, zwiń w jedną kartę.
6. Nie zmieniaj przy tym logiki zapisu, walidacji ani nazw pól.
7. Nagłówek listy z filtrami bierz z sekcji „Nagłówek listy z filtrami”: przełącznik widoku, ciche linki, pigułki statusu i zakres dat pod kreską. Nie składaj go od nowa z pól formularza.
