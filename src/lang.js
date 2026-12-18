'use strict';
// Языки клиента PoE2. По тексту скопированного предмета определяется язык, а служебные подписи приводятся к английским,
// чтобы дальше работал один и тот же разбор. Названия предметов и модов остаются как есть: их понимает сайт трейда того же языка.
// Подписи взяты из client_strings проекта Exiled Exchange 2 (https://github.com/Kvan7/Exiled-Exchange-2, лицензия MIT).

const LANGS = {
  en: { name: 'English', host: 'www.pathofexile.com' },
  ru: {
    name: 'Русский', host: 'ru.pathofexile.com',
    itemClass: 'Класс предмета', rarity: 'Редкость',
    rarities: ['Обычный', 'Волшебный', 'Редкий', 'Уникальный', 'Камень', 'Валюта', 'Задание', 'Гадальная карта'],
    itemLevel: 'Уровень предмета', quality: 'Качество', sockets: 'Гнезда', stack: 'Размер стопки',
    requirements: 'Требования', requires: 'Требуется', level: 'Уровень',
    corrupted: ['Осквернено', 'Дважды осквернено'], mirrored: 'Отражено', unidentified: /^Неопознано(?:\s*\(.*\))?$/,
    superior: /^(.*) высокого качества$/, waystone: 'Уровень путевого камня', mapTier: 'Карта Ранг', unscalable: 'Неизменяемое значение',
    mods: { Prefix: 'Префикс', Suffix: 'Суффикс', Implicit: 'Собственное свойство', Enchant: 'Улучшение', Crafted: 'Ремесленное', Fractured: 'Расколотое', Desecrated: 'Очернённое', Unique: 'Уникальное свойство' },
    tier: ['Ранг', 'Уровень'],
  },
  de: {
    name: 'Deutsch', host: 'de.pathofexile.com',
    itemClass: 'Gegenstandsklasse', rarity: 'Seltenheit',
    rarities: ['Normal', 'Magisch', 'Selten', 'Einzigartig', 'Gemme', 'Währung', 'Quest', 'Weissagungskarte'],
    itemLevel: 'Gegenstandsstufe', quality: 'Qualität', sockets: 'Fassungen', stack: 'Stapelgröße',
    requirements: 'Anforderungen', requires: 'Erfordert', level: 'Stufe',
    corrupted: ['Verderbt', 'Doppelt verderbt'], mirrored: 'Gespiegelt', unidentified: /^Nicht identifiziert(?:\s*\(.*\))?$/,
    superior: /^(.*) \(hochwertig\)$/, waystone: 'Wegsteinlevel', mapTier: 'Karte Level', unscalable: 'Nicht skalierbarer Wert',
    mods: { Prefix: 'Präfix-Modifikator', Suffix: 'Suffix-Modifikator', Implicit: 'Impliziter Modifikator', Enchant: 'Verstärkung', Crafted: 'Angefertigt', Fractured: 'Brüchig', Desecrated: 'Entweiht', Unique: 'Einzigartiger Modifikator' },
    tier: ['Level', 'Rang'],
  },
  fr: {
    name: 'Français', host: 'fr.pathofexile.com',
    itemClass: "Classe d'objet", rarity: 'Rareté',
    rarities: ['Normal', 'Magique', 'Rare', 'Unique', 'Gemme', 'Objet monétaire', 'Quête', 'Carte divinatoire'],
    itemLevel: "Niveau de l'objet", quality: 'Qualité', sockets: 'Châsses', stack: "Taille de l'ensemble",
    requirements: 'Prérequis', requires: 'Prérequis', level: 'Niveau',
    corrupted: ['Corrompu', 'Double Corruption'], mirrored: 'Reflété', unidentified: /^Non identifié(?:\s*\(.*\))?$/,
    superior: /^(.*) (?:supérieur|supérieure|supérieurs|supérieures)$/, waystone: 'Palier de Pierre de téléportation', mapTier: 'Carte Palier', unscalable: 'Valeur fixe',
    mods: { Prefix: 'Préfixe :', Suffix: 'Suffixe :', Implicit: 'Modificateur Implicite', Enchant: 'Amélioration', Crafted: 'Artisanat', Fractured: 'Fissuré', Desecrated: 'Profané', Unique: "Modificateur d'Objet unique" },
    tier: ['Palier', 'Rang'],
  },
  es: {
    name: 'Español', host: 'es.pathofexile.com',
    itemClass: 'Clase de objeto', rarity: 'Rareza',
    rarities: ['Normal', 'Mágico', 'Raro', 'Único', 'Gema', 'Objetos monetarios', 'Misión', 'Carta de adivinación'],
    itemLevel: 'Nivel de objeto', quality: 'Calidad', sockets: 'Engarces', stack: 'Tamaño de la pila',
    requirements: 'Requisitos', requires: 'Requiere', level: 'Nivel',
    corrupted: ['Corrupto', 'Doblemente corrupto'], mirrored: 'Reflejado', unidentified: /^Sin identificar(?:\s*\(.*\))?$/,
    superior: /^(.*) (?:Superior|Superiores)$/, waystone: 'Grado de la piedra guía', mapTier: 'Mapa Grado', unscalable: 'Valor fijo',
    mods: { Prefix: 'Mod. de prefijo', Suffix: 'Mod. de sufijo', Implicit: 'Mod. implícito', Enchant: 'Mejoría', Crafted: 'de fabricación', Fractured: 'fracturado', Desecrated: 'profanado', Unique: 'Mod. único' },
    tier: ['Grado', 'Rango'],
  },
  pt: {
    name: 'Português', host: 'br.pathofexile.com',
    itemClass: 'Classe do Item', rarity: 'Raridade',
    rarities: ['Normal', 'Mágico', 'Raro', 'Único', 'Gema', 'Moeda', 'Missão', 'Carta de Adivinhação'],
    itemLevel: 'Nível do Item', quality: 'Qualidade', sockets: 'Encaixes', stack: 'Tamanho da Pilha',
    requirements: 'Requisitos', requires: 'Requer', level: 'Nível',
    corrupted: ['Corrompido', 'Corrompido Duas Vezes'], mirrored: 'Espelhado', unidentified: /^Sem Identificação(?:\s*\(.*\))?$/,
    superior: /^(.*) Superior$/, waystone: 'Nível da Pedra-guia', mapTier: 'Mapa Nível', unscalable: 'Valor não escalável',
    mods: { Prefix: 'Modificador de Prefixo', Suffix: 'Modificador de Sufixo', Implicit: 'Modificador Implícito', Enchant: 'Melhoria', Crafted: 'Criou', Fractured: 'Rompido:', Desecrated: 'Profanado:', Unique: 'Modificador Único' },
    tier: ['Nível', 'Grau'],
  },
  ja: {
    name: '日本語', host: 'jp.pathofexile.com',
    itemClass: 'アイテムクラス', rarity: 'レアリティ',
    rarities: ['ノーマル', 'マジック', 'レア', 'ユニーク', 'ジェム', 'カレンシー', 'クエスト', '占いカード'],
    itemLevel: 'アイテムレベル', quality: '品質', sockets: 'ソケット', stack: 'スタック数',
    requirements: '装備要求', requires: '装備条件', level: 'レベル',
    corrupted: ['コラプト状態', 'ダブルコラプト状態'], mirrored: 'ミラー状態', unidentified: /^未鑑定(?:\s*\(.*\))?$/,
    superior: /^上質な (.*)$/, waystone: 'ウェイストーンティア', mapTier: 'マップ ティア', unscalable: 'スケールできない値',
    mods: { Prefix: 'プレフィックスモッド', Suffix: 'サフィックスモッド', Implicit: '暗黙モッド', Enchant: 'エンハンス', Crafted: 'クラフト', Fractured: 'フラクチャー', Desecrated: '冒涜', Unique: 'ユニークモッド' },
    tier: ['ティア', 'ランク'],
  },
  ko: {
    name: '한국어', host: 'poe.kakaogames.com',
    itemClass: '아이템 종류', rarity: '아이템 희귀도',
    rarities: ['일반', '마법', '희귀', '고유', '젬', '화폐', '퀘스트', '점술 카드'],
    itemLevel: '아이템 레벨', quality: '퀄리티', sockets: '홈', stack: '중첩 개수',
    requirements: '요구사항', requires: '요구 사항', level: '레벨',
    corrupted: ['타락', '두 번 타락'], mirrored: '복제', unidentified: /^미확인(?:\s*\(.*\))?$/,
    superior: /^상급 (.*)$/, waystone: '경로석 등급', mapTier: '지도 등급', unscalable: '변경이 불가능한 값',
    mods: { Prefix: '접두어 속성 부여', Suffix: '접미어 속성 부여', Implicit: '고정 속성 부여', Enchant: '향상', Crafted: '제작된', Fractured: '분열된', Desecrated: '훼손된', Unique: '고유 속성 부여' },
    tier: ['등급', '티어'],
  },
  th: {
    name: 'ไทย', host: 'th.pathofexile.com',
    itemClass: 'ชนิดไอเทม', rarity: 'ความหายาก',
    rarities: ['ปกติ', 'เมจิก', 'แรร์', 'ยูนิค', 'หิน', 'เงินตรา', 'เควสต์', 'ไพ่พยากรณ์'],
    itemLevel: 'เลเวลไอเทม', quality: 'ค่าคุณภาพ', sockets: 'รู', stack: 'ขนาดกอง',
    requirements: 'เงื่อนไข', requires: 'ต้องการ', level: 'เลเวล',
    corrupted: ['มีมลทิน', 'มีมลทินคู่'], mirrored: 'ถูกสะท้อน', unidentified: /^ยังไม่ได้ตรวจสอบ(?:\s*\(.*\))?$/,
    superior: /^Superior (.*)$/, waystone: 'ระดับศิลานำทาง', mapTier: 'แผนที่ ระดับ', unscalable: 'ไม่สามารถเพิ่มผลของค่าตัวเลขนี้ได้',
    mods: { Prefix: 'ม็อดพรีฟิกซ์', Suffix: 'ม็อดซัฟฟิกซ์', Implicit: 'ม็อดแฝง', Enchant: 'เอนแชนท์', Crafted: 'ที่ถูกคราฟท์', Fractured: 'แตกร้าว', Desecrated: 'สามานย์', Unique: 'ม็อดยูนิค' },
    tier: ['ระดับ', 'แรงค์'],
  },
  'cmn-Hant': {
    name: '繁體中文', host: 'pathofexile.tw',
    itemClass: '物品種類', rarity: '稀有度',
    rarities: ['中', '魔法', '稀有', '傳奇', '寶石', '通貨', '任務', '命運卡'],
    itemLevel: '物品等級', quality: '品質', sockets: '插槽', stack: '堆疊數量',
    requirements: '需求', requires: '需求', level: '等級',
    corrupted: ['已汙染', '雙重 Corrupted'], mirrored: '已複製', unidentified: /^未鑑定(?:\s*\(.*\))?$/,
    superior: /^精良的 (.*)$/, waystone: '換界石階級', mapTier: '地圖 階級', unscalable: '無法變動的值',
    mods: { Prefix: '前綴', Suffix: '後綴', Implicit: '固定詞綴', Enchant: '附魔', Crafted: '已工藝', Fractured: '已破裂', Desecrated: '已褻瀆', Unique: '傳奇詞綴' },
    tier: ['階級', '等級'],
  },
};

const RARITY_EN = ['Normal', 'Magic', 'Rare', 'Unique', 'Gem', 'Currency', 'Quest', 'Divination Card'];

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const labelRe = (label) => new RegExp(`^${escape(label)}\\s*[:：]\\s*`);
const rarityRes = Object.entries(LANGS).filter(([c]) => c !== 'en').map(([code, l]) => [code, new RegExp(`(^|\\n)\\s*${escape(l.rarity)}\\s*[:：]\\s*\\S`)]);

// Код языка по тексту предмета (по строке «Редкость: …»), null если это не предмет
function detect(text) {
  const s = String(text);
  if (/(^|\n)\s*Rarity:\s*\S/.test(s)) return 'en';
  const hit = rarityRes.find(([, re]) => re.test(s));
  return hit ? hit[0] : null;
}

// Заголовок мода «{ Префикс "…" (Уровень: 4) — … }» → английские слова, по которым его разбирает парсер
function modHeader(line, L) {
  let out = line.replace(/[«„“”]/g, '"').replace(/»/g, '"');
  // длинные названия первыми: «Уникальное свойство» раньше, чем короткое слово внутри него
  for (const [en, loc] of Object.entries(L.mods).sort((a, b) => b[1].length - a[1].length)) {
    if (out.includes(loc)) out = out.replace(loc, en);
  }
  for (const word of L.tier) {
    const re = new RegExp(`\\(\\s*${escape(word)}\\s*[:：]\\s*(\\d+)\\s*\\)`);
    if (re.test(out)) return out.replace(re, '(Tier: $1)');
  }
  return out;
}

function translateLine(line, L) {
  if (/^\{.*\}$/.test(line)) return modHeader(line, L);
  let m = line.match(labelRe(L.itemClass));
  if (m) return 'Item Class: ' + line.slice(m[0].length);
  if ((m = line.match(labelRe(L.rarity)))) {
    const value = line.slice(m[0].length).trim();
    const i = L.rarities.indexOf(value);
    return 'Rarity: ' + (i >= 0 ? RARITY_EN[i] : value);
  }
  const labels = [[L.itemLevel, 'Item Level'], [L.quality, 'Quality'], [L.sockets, 'Sockets'], [L.stack, 'Stack Size'], [L.waystone, 'Waystone Tier'], [L.mapTier, 'Map Tier']];
  for (const [loc, en] of labels) {
    if ((m = line.match(labelRe(loc)))) return `${en}: ${line.slice(m[0].length)}`;
  }
  const levelWord = new RegExp(escape(L.level), 'g');
  if ((m = line.match(labelRe(L.requires))) && line.length > m[0].length) return 'Requires: ' + line.slice(m[0].length).replace(levelWord, 'Level');
  if (line === L.requirements || (labelRe(L.requirements).test(line) && line.replace(labelRe(L.requirements), '') === '')) return 'Requirements:';
  if ((m = line.match(labelRe(L.level)))) return 'Level: ' + line.slice(m[0].length);
  if (L.corrupted.includes(line)) return 'Corrupted';
  if (line === L.mirrored) return 'Mirrored';
  if (L.unidentified.test(line)) return 'Unidentified';
  return line.replace(new RegExp(`\\s*—\\s*${escape(L.unscalable)}$`), '');
}

// Текст предмета на любом языке → { lang, text с английскими подписями }
function normalize(text) {
  const lang = detect(text);
  if (!lang || lang === 'en') return { lang: lang || 'en', text: String(text) };
  const L = LANGS[lang];
  const lines = String(text).replace(/\r/g, '').split('\n').map((l) => translateLine(l.trim(), L));
  return { lang, text: lines.join('\n') };
}

// «Хорошего качества»: убрать пометку из названия базы
function stripSuperior(name, lang) {
  const re = lang && lang !== 'en' ? LANGS[lang].superior : /^Superior (.*)$/;
  const m = String(name).match(re);
  return m ? m[1] : String(name);
}

module.exports = { LANGS, detect, normalize, stripSuperior };
