# limit-band

Eine Leiste über dem Eingabefeld von Claude Code. Sie zeigt auf einen Blick, wie voll der Kontext des Gesprächs ist und wie viel der Nutzungslimits (5 Stunden und Woche) schon verbraucht ist, jeweils mit Uhrzeit des nächsten Resets.

- Cache-Countdown ganz rechts als Kuchen-Symbol (● ◕ ◑ ◔ ◌) mit Restzeit, Farbe von grün nach rot, kurz bevor der Cache kalt wird
- Ein Klick auf den Cache-Countdown schaltet „Warmhalten“ an (☕): kurz vor Ablauf schickt die Leiste eine Mini-Nachricht, damit der Cache warm bleibt (höchstens 8-mal hintereinander ohne eigene Nachricht)
- 5-Stunden-Balken in 5 Segmenten, Wochenbalken in 7 Segmenten, Trennstriche zwischen den Anzeigen
- Abgerundete Balken mit Farbverlauf: grün bis 70 %, gelb ab 70 %, rot ab 90 %
- Desktop-App, VS Code und Mobil: grafische Leiste, hell und dunkel
- Terminal: einfache Variante aus farbigen Blöcken
- Die Limit-Werte erscheinen nach der ersten Antwort und nur mit einem Claude-Abo

## Installation

Im Eingabefeld von Claude Code:

```
/plugin install limit-band --marketplace gansderalte-prog/limit-band
```

Die Frage, ob der Marketplace hinzugefügt werden soll, mit `y` bestätigen und als Bereich `user` wählen, damit die Leiste in allen Projekten erscheint.

Aus einer Shell:

```
claude plugin install limit-band --marketplace gansderalte-prog/limit-band
```
