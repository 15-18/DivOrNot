'use strict';
// Образцы текста предмета PoE2: расширенный вид (Ctrl+Alt+C) взят по описанию формата из открытых тестов Exiled Exchange 2,
// обычный вид (Ctrl+C) собран по тому же формату без заголовков модов.
module.exports = {
  rareRingAdvanced: `Item Class: Rings
Rarity: Rare
Rune Loop
Prismatic Ring
--------
Requires: Level 45
--------
Item Level: 79
--------
{ Implicit Modifier — Elemental, Fire, Cold, Lightning, Resistance }
+8(7-10)% to all Elemental Resistances
--------
{ Prefix Modifier "Vaporous" (Tier: 3) — Defences }
+143(124-151) to Evasion Rating
{ Suffix Modifier "of the Wrestler" (Tier: 7) — Attribute }
+12(9-12) to Strength
{ Suffix Modifier "of Warmth" (Tier: 3) — Mana }
8(8-12)% increased Mana Regeneration Rate
{ Suffix Modifier "of the Penguin" (Tier: 7) — Elemental, Cold, Resistance }
+15(11-15)% to Cold Resistance
`,
  rareRingPlain: `Item Class: Rings
Rarity: Rare
Rune Loop
Prismatic Ring
--------
Requires: Level 45
--------
Item Level: 79
--------
+8% to all Elemental Resistances (implicit)
--------
+143 to Evasion Rating
+12 to Strength
8% increased Mana Regeneration Rate
+15% to Cold Resistance
`,
  rareBowAdvanced: `Item Class: Bows
Rarity: Rare
Oblivion Strike
Rider Bow
--------
Physical Damage: 36-61
Critical Hit Chance: 5.00%
Attacks per Second: 1.20
--------
Requires: Level 51, 103 (augmented) Dex
--------
Item Level: 80
--------
{ Prefix Modifier "Shocking" (Tier: 4) — Damage, Elemental, Lightning, Attack }
Adds 5(1-5) to 82(62-89) Lightning Damage
{ Suffix Modifier "of Radiance" (Tier: 1) — Attack }
+57(41-60) to Accuracy Rating
15% increased Light Radius
`,
  unique: `Item Class: Foci
Rarity: Unique
The Eternal Spark
Crystal Focus
--------
Energy Shield: 44 (augmented)
--------
Requires: Level 26, 43 (augmented) Int
--------
Item Level: 81
--------
{ Unique Modifier — Defences }
56(50-70)% increased Energy Shield
{ Unique Modifier — Elemental, Lightning, Resistance }
+26(20-30)% to Lightning Resistance
--------
A flash of blue, a stormcloud's kiss,
her motionless dance the pulse of bliss
`,
  currencyStack: `Item Class: Stackable Currency
Rarity: Currency
Exalted Orb
--------
Stack Size: 3/20
--------
Augments a Rare item with a new random modifier
--------
Right click this item then left click a Rare item to apply it.
`,
  magic: `Item Class: Two Hand Maces
Rarity: Magic
Crackling Temple Maul of the Brute
--------
Physical Damage: 35-72
--------
Requires: Level 28, 57 (augmented) Str
--------
Item Level: 32
--------
Adds 1 to 50 Lightning Damage
+25 to Strength
`,
  withRuneAndFlags: `Item Class: Crossbows
Rarity: Rare
Dragon Core
Siege Crossbow
--------
Quality: +29% (augmented)
--------
Sockets: S S
--------
Item Level: 82
--------
36% increased Physical Damage (rune)
--------
173% increased Physical Damage
+7 to Level of all Projectile Skills (fractured)
--------
Corrupted
`,
  notAnItem: 'hello, this is just some text',
};
