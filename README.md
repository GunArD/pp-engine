# P&P-Engine

A tiny, zero-dependency soundboard for pen & paper game sessions. Runs entirely
in the browser — no install, no build step.

## Run it

Open `index.html` in a Chromium-based browser (Chrome / Edge / Brave):

```
xdg-open index.html        # Linux
open index.html             # macOS
```

Or serve the folder (recommended for consistent behavior):

```
python3 -m http.server 8080
# then visit http://localhost:8080
```

## The three layers

| Layer   | Behavior |
|---------|----------|
| Ambient | Loops forever. Changing the sound crossfades old → new over the *Ambient fade* duration. |
| Music   | Loops. Changing the sound starts the new one **instantly** while the old fades out over the *Music fade* duration. |
| SFX     | One-shot. Every trigger is an independent voice, so repeated triggers stack on top of each other (soft cap of 16 concurrent voices). |

Each layer has its own volume slider and mute button. **Stop all**, the master
volume and a *now playing* line sit in the always-visible bar at the top; the fade
durations (applied live) are in **⚙ Settings**.

Nothing ever ducks or stops the layers automatically. The Grimoire **reveal** and the
**shop** have no music of their own: each can fire one of the loaded sound effects
(**Reveal sound** and **Verkauft sound** in ⚙ Settings), and whatever else is playing
keeps playing.

## Layout (half a screen works)

- **Narrow windows (below 1200 px wide)**, e.g. half a screen next to your notes, show **one panel at a
  time**: switch with the tabs under the header (**Audio · Screen · Grimoire · Players**)
  or **Alt+1…4**. A dot on a tab means something is live there: the player window is
  open (Screen), or a reveal or shop is running (Grimoire). Wider windows show all panels
  side by side.
- **Fold sections:** click a section heading (Ambient, Music, Tokens, Owned, …) to fold it.
  On wide windows, a panel heading folds the whole panel. Folded sections, the active
  tab and the Grimoire sub-tab are remembered.
- **⚙ Settings** (top right) holds what you rarely change: the theme, fades, reveal
  sound, the reveal delay, falloff, and the shop's base price and variance.
- Explanations are tooltips: hover a heading or a control.
- **Messages** appear as short toasts at the bottom of the window.
- **Undo:** removing a sound, visual, token, player (together with their token), shop
  ware or a whole shop shows *Removed «…» — ↶ Undo* for 8 seconds. Undo puts it back
  exactly where it was. Loading another adventure folder confirms all pending removals.
- **Folder badge** in the header: *📁 name* (settings are saved into the folder),
  *📁 no folder*, *📁 read-only*, or *· no write access* (click it to grant permission again).
- Sound and visual names are shown without their file extension. The full file name is
  in the tooltip.

## How to use

- **Add sounds:** drop audio files anywhere on the section of the layer you want
  (Ambient, Music, Sound effects), or click its **+ Add** button to browse.
  Any format the browser can decode works (wav, mp3, ogg, flac, m4a, …).
- **Ambient / Music:** click a sound to play it; click it again to stop.
- **SFX:** click a button to fire the sound. Click repeatedly to overlap.
  **Right-click** a button to stop all playing instances of that sound.
- **Stop all:** button in the top bar kills every layer at once.

## Portable adventure folders

For per-adventure / per-GM setups, keep your sounds in a folder like this:

```
my-adventure/
  ambient/        → loads into the Audio panel (ambient layer)
  music/          → loads into the Audio panel (music layer)
  soundeffects/   → loads into the Audio panel (sfx layer)   (aliases: sfx, effects)
  visuals/        → loads into the Player screen panel (aliases: images, pictures, art, handouts)
  database/       → loads into The Unholy Grimoire panel (aliases: db, databases, grimoire)
  settings.json   → fade durations + volumes + player tokens + player roster + owned grimoire entries + reveal delay + reveal sound + saved shops (written automatically)
```

- Click **Load folder…** and pick the adventure folder. The panels are replaced
  with the folder's sounds (clean state per adventure), and its `settings.json`
  is applied if present. Later volume/fade changes are written back to
  `settings.json` automatically.
- The folder handle is remembered (IndexedDB): in Chromium the adventure
  usually **auto-loads on startup** after the first grant; if the browser
  demands a prompt, use the Load folder button once.
- Folder names are matched case-insensitively; unknown subfolders are ignored.
- **Save settings** writes `settings.json` into the loaded folder on demand
  (useful if you want an explicit save point, or to force the write after
  changing the permission state).

Copying the whole folder between machines or GMs carries sounds *and* settings.

### Browsers that block folder writing (Brave, Firefox)

Writing `settings.json` back into the folder needs the **File System Access
API** (`showDirectoryPicker`). **Brave disables it by default**, and Firefox
doesn't ship it at all. In that case the app falls back to a read-only folder
input: everything still *loads* (sounds, visuals, database and the folder's
`settings.json`), but settings can't be written into the folder automatically —
they stay in the browser's localStorage, and the header badge shows
*📁 read-only*.

- **Save settings** then downloads a `settings.json` you can move into the
  folder by hand (a last resort, not automatic).
- **To get full automatic saving in Brave:** open `brave://flags`, search for
  **File System Access API**, enable it and relaunch Brave. After that the
  normal Load-folder flow works: a persistent handle is stored, `settings.json`
  is written automatically, and the adventure auto-loads on startup.

## Player window (second display)

Click **▣ Screen: off** in the **Player screen panel** to open a second window — the
button flips to **▣ Screen: on** and closes the window when clicked again. Drag the
window onto your second display and let the players look at it while you run the game.

- The **Player screen panel** lists images and PDFs (added manually via drag & drop, or
  autoloaded from the adventure folder's `visuals/` subfolder) and also hosts the player
  token controls (see below).
- Click a visual to show it fullscreen on the player window; click it again (or use
  **Clear**) to blank the screen. **Clear** also hides the player tokens (the token
  setup is kept — bring them back with **Hide all / Show all**). **Blackout** hides the
  content without losing it.
- The player window has its own fullscreen toggle (⛶ button or **F** key; F11 works
  too). It shows the current filename in the corner.
- Reopening the player window restores whatever was last shown — all state lives in
  the control surface.
- Images render with `object-fit: contain`; PDFs use the browser's built-in viewer
  (scroll/zoom as usual).

## Player tokens (position tracker)

For showing where characters stand on a map, use the token controls in the
**Player screen** panel:

- **Every player in the Player Overview automatically owns a token** (name, colour,
  shape). The token's name follows the player's name field live; removing the player
  removes the token. Older saves without tokens are topped up automatically on load.
- **+ Add token** creates an extra free-floating token (not linked to a roster entry).
  Every new token enters **hidden** — reveal it on the player screen with its **◉** toggle.
  Each token row has a shape picker (circle, square, triangle, diamond, star, hexagon),
  a colour picker, a name field and a **◉/○ visibility toggle** — hidden tokens are
  invisible on the player screen but stay dimmed (and draggable) on the mini-stage.
  Shape, colour, name and position changes appear on both surfaces immediately.
- **The mini-stage has the player window's shape:** the player window reports its size
  (also after resizing, fullscreen or moving it to another display) and the mini-stage takes
  the same aspect ratio, with the shown image fitted the same way, so a dot sits on exactly the
  spot of the map where the token appears. The last size is remembered while the window is closed.
  Images on the player screen are always scaled to fit the window (small images are scaled up).
  The dots are drawn to scale too: with the **Size** slider they grow and shrink live, covering
  the same part of the map as the tokens on the player screen. Token names are drawn under the dots like on
  the player screen, scaled the same way (never smaller than 7 px, so they stay readable).
- **Move tokens two ways, synced:** drag the dots on the mini-stage in the panel,
  or drag the tokens directly on the player screen (touch works too). Both stay in
  sync; the control surface is the source of truth. Positions are percentage-based,
  so they survive any window size.
- **Select several tokens:** drag a rectangle on empty space of the mini-stage; every token
  whose centre lies inside is selected (ringed on the stage, highlighted in the list, *N selected*
  next to the heading). Shift/Ctrl + drag adds to the selection, Shift/Ctrl-click toggles a single
  dot, a click on empty space or **Esc** clears it. With several tokens selected:
  - dragging any selected dot moves the whole group and keeps the spacing; the group stops as a
    block at the stage edge. Dragging a selected token on the player screen moves the others too;
  - changing **shape**, **colour** or **◉** in a selected token's row changes all selected tokens;
  - **✕** on a selected row, or **Delete**, removes all of them (one ↶ Undo brings them all back).

  The selection is only on the GM side: the players don't see it, and it isn't saved.
- **Size** slider sets the symbol size (px). **◉ Hide all / ○ Show all** toggles the
  whole token layer on the player screen (per-token hiding on top of that). Blackout
  still covers everything, tokens included.
- Token setups are saved into the adventure's `settings.json` (and localStorage),
  so they travel with the folder and load with the adventure.

Typical flow: show a battle map from the Player screen panel, toggle tokens on, and drag
them around as the scene unfolds.

## The Unholy Grimoire (database randomizer)

Every `.json` file in the adventure's `database/` subfolder is loaded into the
**Unholy Grimoire** panel. Each file is an array of entries shaped like:

```json
{ "title": "…", "type": "Ability", "subtype": "…", "level": 2,
  "description": "…", "lore": "…", "requires": ["Other Ability"] }
```

- **Roll:** set how many entries you want per **type** (types are discovered from the
  data), pick a **target level**, and hit ⚄ Roll. Rolls are level-weighted: an entry's
  probability falls off exponentially with its distance from the target level
  (`weight = falloff ^ |level − target|`; the Falloff slider controls the curve —
  0.50 means one level away is half as likely as on-target).
- **Per-subtype counts:** click a type's name (or its **▸**) in the Draw section to unfold
  one count per subtype. Subtype counts draw only from that subtype; the type's own count
  then draws from all subtypes on top of that, so the type gets *type count + subtype counts*
  entries in total, never the same entry twice. The type row shows *+N by subtype* while
  any subtype count is set. Counts and unfolded types are kept while the page is open
  (not saved to `settings.json`).
- **Requires:** the only gate before a roll — an entry appears in the pool exactly
  when its `requires` titles are all covered by the owned entries (and it is not
  owned itself). Owned entries are excluded from the pool. **This check only applies to
  entries of type `Fähigkeit`** — for every other type (Trank, Gegenstand, Zauberbücher, …)
  `requires` is ignored when rolling; it is still shown on the card and in the detail view,
  marked *(not checked)*. The gated types are set in `REQUIRES_GATED_TYPES` in `js/grimoire.js`.
- **Follow-ups:** once the player owns an entry that other entries list in their
  `requires`, every roll guarantees **exactly one** such follow-up per type (if any is
  eligible); the remaining slots are drawn from entries without requirements. Only when
  those run out are the extra slots filled with further follow-ups. Like the requires
  check, this only applies to type `Fähigkeit`. The shop rolls its wares the same way.
- **Owned:** check entries in the Owned list (searchable, **Database** sub-tab) to track what the player
  already has; the pool hints update live. Owning entries persists into the
  adventure's `settings.json`, so it travels with the folder.
- **Search & manual picks:** the Owned list doubles as a database browser — its
  search box filters every entry by title, type or subtype. Each row has a **+**
  button that adds that exact entry to the roll results (grouped by type,
  duplicates rejected, eligibility not enforced — it's a GM override), and
  clicking an entry's title opens a full-detail view (description, lore,
  requires, source). Result cards are compact (one line of description); click the
  title for the full text and lore. **↻** rerolls just that entry, and **✕** removes it from the roll results again.
- **↻ Reroll one entry:** replaces a single result with a new draw of the same type — and the
  same subtype if it was drawn by a subtype count (manual adds reroll from the whole type).
  Eligibility and level weighting apply as usual, nothing already in the results is drawn
  again, and a follow-up is replaced by another follow-up when possible. Not available while a
  reveal is running. The shop's wares have the same **↻** (new ware, new price; sold wares stay).
- **Claim:** ownership changes only via the Owned-list checkboxes — clicking a
  rolled result card just shows a status reminder. ✕ Clear results only clears
  the rolled cards, not the owned list.

### The reveal — trading cards on the player screen

After a roll, **☠ Reveal on player screen** turns the rolled choices into trading
cards on the player window (it opens the window if needed). The overlay sits on top
of everything currently on the player screen but does **not** clear it — the backdrop
is translucent, so whatever was showing stays faintly visible underneath.

- The cards are **leather in the theme's colours** on both sides (dark themes: a leather tinted
  with the theme's accent hue; light themes: parchment-coloured leather). They start **face-down** (the back shows the campaign logo, a
  hand-drawn eye with a vertical line through it, in the theme's accent colour) and flip around to
  face the players after the **Reveal after** delay (⚙ Settings; default 8 s, persisted per
  adventure in `settings.json`).
- **Reveal sound** (⚙ Settings → Grimoire reveal): pick one of the loaded sound effects.
  It fires once when a roll is revealed on the player screen, just like its SFX button
  (fire and forget, stacks, SFX volume and mute apply). The other audio is **not**
  ducked: whatever is playing keeps playing. **— none —** turns it off; choosing a sound
  plays a preview. The choice is saved in `settings.json` (`grimoire.revealSound`).
- To end the reveal, the GM clicks a **pulsing result card** in the Unholy Grimoire
  panel (during a reveal the result cards double as choice buttons) — or the
  **■ End reveal** button. The overlay fades out. Nothing about ownership changes;
  that stays a manual decision in the Owned list.
- **Card text size:** all cards on screen share one text size. It is the largest size at which
  the fullest card's text uses **80 %** of the card's height and no word has to be split.
  The size grows up to 2× and shrinks as far as needed, so short draws get big text and nothing
  is ever cut off. Title, type line, description and lore scale together. Price and VERKAUFT
  stamp stay put. The size is re-checked on resize and on theme/font changes. Shop cards work
  the same way. The 80 % and 2× are `TARGET_FILL` / `MAX_GROW` in `js/player.js`.
- A new roll, ✕ Clear results or loading another adventure folder tears down an
  active reveal first. If the player window is closed and reopened mid-reveal, the
  cards come back in the correct state (face-down or already turned).

### The shop (Laden)

The **🛒 Shop** sub-tab of the Grimoire panel rolls a priced selection of wares from
the database. It uses the same type counts, target level, falloff and `requires`
rules as a normal roll.

- **Currency:** every price is calculated and stored in **Münzen**, a single number
  where 1 Münze = 1 Bronze. The coins only make paying easier at the table:
  5 Bronze = 1 Silber, 5 Silber = 1 Gold, 4 Gold = 1 Platin (so Silber = 5, Gold = 25 and
  Platin = 100 Münzen). The GM panel shows the coin split next to every price
  (e.g. `137` → `1 P · 1 G · 2 S · 2 B`), while the player screen shows `137 Münzen`.
- **Pricing** (⚙ Settings → Shop): pick a **price curve**:
  - **Linear:** `base + step × level`. With step = base this is `base × (level + 1)`,
    which is the default and what older saves use.
  - **Exponential:** `base × factor^level`. With 1.5, each level costs 50 % more than the one below.
  - **Flat:** every ware costs the base price, whatever its level.

  Then a random spread of ±*variance* % is applied and the price is rounded to whole coins of
  the chosen kind (**Round to** 1 / 5 / 25 / 100 Münzen, i.e. Bronze / Silber / Gold /
  Platin), never below one such coin. A preview shows the price at levels 0–10. Changes
  apply to newly added wares; **↻ Reprice** rolls new prices for every unsold ware in the
  active shop.
- **Type price offsets** (⚙ Settings, below *Shop*): one row per database type. The
  Münzen entered there are added to the base price for every ware of that type, before the
  price curve, variance and rounding (negative = cheaper; the base never drops below 0, and a
  price never below one coin). E.g. Trank +20 with the linear curve: `(base + 20) + step × level`.
  The row shows that type's price at levels 0 / 5 / 10.
  Click a type's name (or **▸**) to unfold one offset per **subtype**. A subtype offset is
  added on top of its type's: `base + type offset + subtype offset` (e.g. Trank +20,
  Trank · Gift +15 → poisons start at base + 35). Offsets apply to new wares; **↻ Reprice**
  updates the active shop. They are saved with the other pricing settings in `settings.json`.
- **Before opening:** edit any price directly (Münzen), reroll a single ware with **↻**, remove wares with **✕**, and add
  any database entry with the **🛒** button in the Owned/search list. Duplicates are
  rejected, and eligibility isn't checked, so this works as a GM override.
- **☠ Open shop on player screen** shows the wares **face up** as trading cards with
  their price underneath, until **■ Close shop**. The audio is left untouched: whatever
  is playing keeps playing when the shop opens or closes. Only one overlay is shown at a time: starting a grimoire
  reveal closes the shop.
- **Verkauft sound** (⚙ Settings → Shop): pick one of the loaded sound effects. It fires
  once every time a ware is marked sold, just like its SFX button (fire and forget, stacks,
  SFX volume and mute apply). **— none —** turns it off; choosing a sound plays a preview.
  The choice is saved with the shop settings in `settings.json` (`grimoire.shop.soldSound`).
- **VERKAUFT:** clicking a ware in the GM panel marks it sold. On the player screen
  the card flips face-down with a VERKAUFT stamp across its back, and its price is crossed out.
  Click it again to put it back on sale. Selling never changes the Owned list.
- **Saved shops:** every shop is saved automatically, including name, wares, prices and
  sold flags. The cards are stored as a snapshot, so a shop reopens exactly as it was
  even if the database changes. Pick a shop in the **Shop** dropdown to reopen it,
  rename it in the name field, use **+ New** for an empty shop, or **🗑 Delete** it. Shops
  are stored in the adventure's `settings.json` (`grimoire.shop`) and travel with the folder.

### The brewing station (⚗ Brewing)

The **⚗ Brewing** sub-tab of the Grimoire panel is a recipe finder for potions.

- **Ingredients** are all database entries with subtype `Zutat`. **Potions (recipes)** are
  all entries whose `requires` lists only ingredients; in the shipped data these are the Tränke.
- Click ingredients to select them. The list below shows every potion that contains **all**
  selected ingredients. Potions you can brew from the selection alone are marked
  **✓ complete** and listed first; the others say how many ingredients are missing.
- While something is selected, ingredients that still appear in one of those potions are
  **highlighted**. Ingredients that would leave no potion at all are dimmed. The number on
  each ingredient is how many of the listed potions use it.
- In a potion card, the selected ingredients are solid and the missing ones are dashed.
  Click a missing one to select it as well. The title opens the full entry, **+** adds the
  potion to the roll results and **🛒** to the active shop.
- Ingredients the player owns (Owned list) carry a small **●**. The search box filters the
  ingredients; **✕ Clear selection** starts over. Brewing never changes the Owned list.

### The ability tree (✦ Fähigkeiten)

The **✦ Fähigkeiten** sub-tab works like the brewing station, but for entries of type
`Fähigkeit`, whose `requires` point at other abilities and form chains.

- Click abilities to **mark** them (what a character has or is considering). The search box
  and the subtype dropdown filter the list; marked abilities always stay visible.
  **⇐ Owned** marks every ability checked in the Owned list, **✕ Clear** starts over.
- While something is marked, the abilities are highlighted:
  **glowing** = unlocked by a marked ability, **dashed** = combines with a marked ability
  (both are required together by the same ability), **dotted** = a prerequisite of a marked
  ability, **dimmed** = unrelated. The number on each ability is how many abilities it unlocks.
- **Unlocks** lists every ability that requires a marked one: **✓ available** when all of its
  requirements are marked (listed first), otherwise how many are still missing.
  **Needs** lists the prerequisites of the marked abilities that aren't marked yet.
- In a card, marked requirements are solid and missing ones dashed (click to mark).
  The title opens the full entry, **✦** marks the ability, **+** adds it to the roll results
  and **🛒** to the active shop. Owned abilities carry a **●**. Nothing here changes the Owned list.

## Player overview

The **Player Overview** panel is the GM's character roster. One tab per player —
switch between them instead of scrolling through everyone at once. **+ Add player**
creates a new sheet (default name `Player N`; the tab label follows the name field
live), and the **✕** on a tab removes that player.

Every field on a sheet is free text — nothing is parsed or validated, so you can
write whatever fits your system:

- **Name**, **Level**, **XP**, **HP** (e.g. `12/18`)
- Attributes: **Stärke**, **Geschick**, **Intelligenz**, **Weisheit**,
  **Charisma**, **Konstitution**
- **Rüstung** and **Angriff**
- Free-text areas for **Modifikatoren**, **Inventar**, **Fähigkeiten** and **Magie**

Edits save automatically: the roster is written into the adventure's
`settings.json` (so it travels with the folder) and, like the tokens, into
localStorage for the no-folder mode.

## Session save

Sound metadata (names, fade durations, volumes, mute flags) is saved automatically
to `localStorage`. In Chromium, file handles are also stored in IndexedDB, so the
**Restore session** button re-opens your previously used files after a one-time
permission prompt. In browsers without the File System Access API, re-add files
after a reload; settings are still remembered.

## Files

```
index.html      UI layout
player.html     player window (second display) layout
css/themes.css  theme palettes + all bundled @font-face declarations
css/style.css   control surface layout & components (theme-agnostic)
css/player.css  player window layout & components (theme-agnostic)
fonts/          bundled OFL fonts for all ten themes + licenses
js/audio.js     audio engine (CrossfadeLayer, SFXLayer, AudioEngine)
js/folders.js   portable adventure folder loading + settings.json
js/grimoire.js  The Unholy Grimoire: database loading, requires gating, rolling
js/shop.js      The Grimoire shop: pricing in Münzen, saved shops, sold state
js/brewing.js   The brewing station: ingredients (subtype Zutat) → matching potions
js/abilities.js The ability tree (✦ Fähigkeiten): marked abilities → what they unlock / need
js/players.js   Player Overview: character roster (tabs, free-text sheets, settings.json persistence)
js/ui.js        UI wiring + theme switching + session persistence
js/layout.js    panel tabs (narrow windows), Grimoire sub-tabs, folding sections, ⚙ settings dialog
js/player.js    player window: renders images/PDFs sent via postMessage
```

## Themes

Ten themes, **one per role-playing genre**, in four groups. Pick one with the **Theme**
dropdown in ⚙ Settings. The choice is a browser preference (localStorage) and applies to
the player window too. The paper genres are the light themes.

| Group | Theme | Look | Display / body fonts | Signature touch |
|---|---|---|---|---|
| Fantasy | **Dark Fantasy** (default) | bone & tarnished gold | Grenze Gotisch / EB Garamond | thin inner gold rule on panels |
| Fantasy | **High Fantasy** *(light)* | illuminated parchment, lapis + vermilion | Uncial Antiqua / Almendra | ❦ fleuron and double rule under headings |
| Horror | **Cosmic Horror** | void indigo, sickly green | Cinzel Decorative / IM Fell English | green fog rising from the bottom |
| Horror | **Gothic Horror** | black velvet, blood crimson + silver | UnifrakturMaguntia / Cormorant Garamond | crimson vignette, silver double borders |
| Historical | **Western** | sepia dust & faded gold | Rye / Zilla Slab | stitched panel edges |
| Historical | **Pirates** *(light)* | sea-chart paper, navy + brass | Pirata One / IM Fell DW Pica | faint chart grid |
| Historical | **Noir** | black, bone & blood red | Germania One / Oswald | hard offset shadows, square corners |
| Sci-Fi | **Steampunk** *(light)* | engineering paper, verdigris + copper | Cormorant Unicase / Libre Caslon Text | brass rivets in panel corners |
| Sci-Fi | **Post-Apocalypse** | concrete, hazard yellow + rust | Black Ops One / Courier Prime | hazard stripes under headings |
| Sci-Fi | **Cyberpunk** | black, cyan + magenta | Orbitron / Share Tech Mono | CRT scanlines, square corners |

Every theme is built the same way (`css/themes.css`):
- background tones;
- ink colours;
- a signature accent;
- a second accent for headings and prices;
- its own pair of display and body fonts;
- the colour of the trading-card leather (`--leather-base`);
- one structural touch.

The palettes are pure CSS variables. The page-wide overlays (fog, vignette, chart grid) appear only on the GM side; the player window keeps a clean view of the map.
The earlier *Alchemy* theme is now **Steampunk**, and a saved *Alchemy* choice switches over automatically.

All fonts are SIL Open Font License and bundled in `fonts/` (with their license
texts), so the app stays fully offline: no web fonts, no external requests. The
trading cards on the player window follow the active theme's palette.
