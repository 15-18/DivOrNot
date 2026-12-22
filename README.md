# DivOrNot

**English** · [Русский](README.ru.md)

A price helper for **Path of Exile 2**: point at an item, press a key, see what it is worth. It also writes prices over Expedition and Ritual rewards, so you can take the most valuable one straight away.

The interface is available in **English and Russian**: it follows the Windows language and can be switched in the settings. Item text is understood in ten game languages.

Download it only from the **[releases page](https://github.com/15-18/DivOrNot/releases/latest)** of this repository. Copies from other places have nothing to do with the project.

## Installation

1. Get `DivOrNot-Setup.exe` from the [latest release](https://github.com/15-18/DivOrNot/releases/latest).
2. Run it. No administrator rights are needed. The installer is not signed, so Windows may warn you: "More info" → "Run anyway".
3. The app appears in the system tray. Set the game to windowed or borderless mode.

## Controls

| Key | What it does |
|---|---|
| **Ctrl+D** over an item | shows its price next to the cursor |
| **Ctrl+D** on a reward window | prices the Expedition or Ritual rewards |
| **F8** | rewards only |
| **Shift+Space** | opens and closes the settings |

The keys work only while the game window is active. You can turn that off and change the keys in the settings.

## Features

- Currency, runes and fragments are priced from poe.ninja; gear is searched on the official trade site.
- Pick the mods, corruption, quality, sockets and item level in the price window and search again.
- Shows where a unique drops and what a boss can drop for a given key.
- Writes prices over Expedition and Ritual rewards as soon as the window opens, and removes them when it closes (on by default).
- Prices skill gems and other rewards missing from poe.ninja on the official trade site; on a scrolled list it tells you if a better reward is out of view.
- Optional (beta, off by default): draws a suggested Expedition explosive route over the open map. Not tested inside the game yet.
- Respects the trade site rate limits and counts down when it has to wait.
- Tells you when a new version is out.

| Item price | Settings |
|---|---|
| <img src="docs/images/price.png" width="300" alt="Item price window"> | <img src="docs/images/settings.png" width="430" alt="Settings window"> |

## More

These pages are in Russian:

- [How it works](docs/guide.md)
- [FAQ](docs/faq.md)
- [For developers](DEVELOPING.md)

## Game rules

One key press means one action: a single Ctrl+C or a single screen capture. Expedition and Ritual prices appear by themselves: while the game window is active, the app looks at the screen a few times a second to notice a reward window (in memory, nothing is saved or sent). You can turn that off in the settings. Apart from that, the screen is watched only for the explosive route, if you turn it on, and while reward labels are shown, to remove them when the window closes. The app does not read game memory or touch the game process. So that your character does not walk on the letter of the price key, the app takes that key press before the game does (a keyboard hook): it sees key presses but reacts only to its own combinations and records nothing. This is an unofficial tool, not made or endorsed by Grinding Gear Games. It has not been tested inside the game yet.

## Acknowledgments

[poe.ninja](https://poe.ninja), [PoE2DB](https://poe2db.tw) and the official Path of Exile 2 trade site. Details in [THIRD_PARTY.md](THIRD_PARTY.md).

## License

[MIT](LICENSE)
