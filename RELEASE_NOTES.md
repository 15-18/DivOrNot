**New in 0.0.6**

- About 200 MB less memory: the four background helpers that pressed keys, watched the active window and copied parts of the screen are now one small program instead of PowerShell. It is compiled from `src/helper.cs` when the app is built; if it cannot start, the old scripts are used.
- The price window closes as soon as you move the cursor out of it.
- Fixed: when text recognition lost words of a long name, an Expedition reward could be priced as a different, cheaper item.

**New in 0.0.4**

- Beta, off by default: an Expedition explosive route drawn over the open map (Settings). The number of explosives is read from the screen. The placement range is still an estimate and the feature has not been tested inside the game.
- Every Expedition reward that can be traded now gets a price: skill and support gems and the runes and flux that poe.ninja does not list are priced from the official trade site (median of the cheapest listings; level 20 gems are searched as level 20+). A shared price file, rebuilt once a day on GitHub and downloaded by the app, makes them available right away; a price that is not there yet shows as "…" for a few seconds. Random rewards ("Unique Ring", "Random Currency") get no label. Price checks of your own items always go first.
- Scrolled reward lists: labels follow the list, and if a more valuable reward you have already seen is above or below the visible part, the top left corner says so.
- Remnant hints: valuable runes next to every Expedition reward, the number of runes on the remnant and whether it is worth taking (rune priorities follow Fubgun's 1.0 Expedition guide).
- The "without a key" option now covers the Ritual window too: prices appear when the window opens, are refreshed after you spend tribute and disappear when it closes.
- Expedition and Ritual prices now appear without a key by default (you can turn it off in Settings; if you had it off before, it is switched on once after the update).
- Prices shown by the key also vanish faster after the reward window closes.
- Reward prices appear much sooner: Expedition lists in under a second, the Ritual window in about a second (the first labels may be refined a moment later).
- Fixed: right after installation the Ritual window could wait tens of seconds, or show nothing, while item pictures were downloading.
- Prices have at most one decimal (10, not 10.0); anything under 1 Divine is shown in Exalted Orbs.
- Fixed: non-English games showed cheap rewards in Div instead of Ex.
- Fixed: a badly read name could show a price range of unrelated items.
- Fixed: with automatic prices, old labels could stay after the list changed, after switching to another program, or after the option was turned off.
- Automatic prices react faster: labels vanish within a fraction of a second after the window closes, and opening another Expedition list replaces the old prices at once instead of showing them for a few seconds.
- Automatic prices are much lighter on the PC and faster: the screen is checked with a tiny helper that copies only a small picture in memory (about 5% of one CPU core instead of about 35%), about four times a second; reading the list no longer needs a full screenshot, name matching is about four times faster, and the text recognition runs at low priority so it yields to the game. If the helper cannot start, the app falls back to the old way and checks less often.
- The Expedition list window is now recognised by its frame, not only by the parchment colour: labels disappear reliably when the window closes even over sandy ground. If the frame is not recognised on your screen, the old colour check is used.
- The "best reward" banner in the top left corner is gone: the best reward is already highlighted where it is.
- Slow prices? The app now writes how long each step took to timings.log next to the settings file (no personal data), so a slow machine can be diagnosed.
- Fixed: a price key pressed while the list was being read was ignored.
- Fixed: an ordinary game screen could be taken for the Ritual window and show a price of an item that is not there.
- Fixed: a screenshot could stay on disk if reading it failed, and a damaged settings file of the game language could stop the app from starting.

**New in 0.0.3**

- Russian Expedition lists are read again: rune and skill rewards were mistaken for the Ritual window or got labels in the wrong places.
- Ritual prices more items, including idols and omens that had no price before.
- Prices load much faster, and matching names is several times quicker.
- Optional: show Expedition reward prices as soon as the list opens, without a key (Settings, off by default).
- Reward labels stay while the reward window is open and disappear when you close it.
- Drop information now comes from PoE2DB. It does not publish drop chances, so chances are no longer shown.

**New in 0.0.2**

- Your character no longer walks when you press Ctrl+D: the app takes the key press before the game gets it. It uses a keyboard hook that reacts only to its own keys and records nothing.
- Checking items one after another while holding Ctrl works every time.
- Reward labels disappear when you move the cursor away from the list (replaced in 0.0.3).

**Installation:** download `DivOrNot-Setup.exe` and run it. No administrator rights are needed. The installer is not signed, so Windows may show a SmartScreen warning: "More info" → "Run anyway".

After installation the app lives in the system tray. **Ctrl+D** prices items and rewards, **Shift+Space** opens the settings. The keys work only while the game is open; you can turn that off in the settings.

This is an unofficial tool, not made or endorsed by Grinding Gear Games.
