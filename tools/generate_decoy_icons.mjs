import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NOUNS = {
  calculator: [
    ["Калькулятор", "m"], ["Счётчик", "m"], ["Расчёт", "m"], ["Вычисления", "pl"], ["Таблица", "f"],
    ["Calculator", "en"], ["Calc", "en"], ["Math", "en"], ["Numeric", "en"],
  ],
  notes: [
    ["Заметки", "pl"], ["Блокнот", "m"], ["Записи", "pl"], ["Черновик", "m"], ["Листы", "pl"],
    ["Notes", "en"], ["Notebook", "en"], ["Memo", "en"], ["Pad", "en"], ["Drafts", "en"],
  ],
  todo: [
    ["Задачи", "pl"], ["Планы", "pl"], ["Дела", "pl"], ["Задачник", "m"], ["Список", "m"],
    ["Tasks", "en"], ["Todos", "en"], ["Planner", "en"], ["Agenda", "en"], ["Checklist", "en"],
  ],
  converter: [
    ["Конвертер", "m"], ["Обмен", "m"], ["Переводчик", "m"], ["Единицы", "pl"],
    ["Converter", "en"], ["Units", "en"], ["Exchange", "en"], ["Swap", "en"], ["Rates", "en"],
  ],
};

const PERSONAL = {
  m: ["Мой", "Личный", "Свой"],
  f: ["Моя", "Личная", "Своя"],
  pl: ["Мои", "Личные", "Свои"],
  en: ["My", "Personal"],
};

const ADJECTIVES = {
  m: ["Быстрый", "Простой", "Умный", "Точный", "Карманный", "Лёгкий", "Чистый", "Ежедневный", "Рабочий"],
  f: ["Быстрая", "Простая", "Умная", "Точная", "Карманная", "Лёгкая", "Чистая", "Ежедневная", "Рабочая"],
  pl: ["Быстрые", "Простые", "Умные", "Точные", "Карманные", "Лёгкие", "Чистые", "Ежедневные", "Рабочие"],
  en: ["Quick", "Smart", "Fast", "Easy", "Daily", "Pocket", "Clear", "Focus", "Simple"],
};

const NEUTRAL_PREFIXES = {
  ru: ["Мини", "Смарт", "Экспресс", "Супер", "Микро"],
  en: ["Mini", "Smart", "Express", "Super", "Micro", "Fast", "Quick"],
};

const SUFFIXES = ["X", "Pro", "Lite", "Plus", "Go", "One", "Air", "Prime", "Core", "Lab", "Hub", "Kit", "24"];

const PALETTES = [
  { bg: "#121316", fg: "#FFFFFF", accent: "#3B82F6" },
  { bg: "#181A20", fg: "#F3F4F6", accent: "#10B981" },
  { bg: "#0F172A", fg: "#F8FAFC", accent: "#38BDF8" },
  { bg: "#1E1B4B", fg: "#FFFFFF", accent: "#818CF8" },
  { bg: "#2E1065", fg: "#FAF5FF", accent: "#C084FC" },
  { bg: "#064E3B", fg: "#ECFDF5", accent: "#34D399" },
  { bg: "#78350F", fg: "#FFFBEB", accent: "#FBBF24" },
  { bg: "#701A75", fg: "#FDF4FF", accent: "#F472B6" },
  { bg: "#1C1917", fg: "#FAFAF9", accent: "#F97316" },
  { bg: "#0C4A6E", fg: "#F0F9FF", accent: "#38BDF8" },
  { bg: "#14532D", fg: "#F0FDF4", accent: "#4ADE80" },
  { bg: "#831843", fg: "#FFF1F2", accent: "#FB7185" },
  { bg: "#18181B", fg: "#FFFFFF", accent: "#A1A1AA" },
  { bg: "#0284C7", fg: "#FFFFFF", accent: "#BAE6FD" },
  { bg: "#16A34A", fg: "#FFFFFF", accent: "#BBF7D0" },
  { bg: "#EA580C", fg: "#FFFFFF", accent: "#FED7AA" },
  { bg: "#4F46E5", fg: "#FFFFFF", accent: "#C7D2FE" },
  { bg: "#0D9488", fg: "#FFFFFF", accent: "#99F6E4" },
  { bg: "#E11D48", fg: "#FFFFFF", accent: "#FECDD3" },
  { bg: "#475569", fg: "#F8FAFC", accent: "#94A3B8" },
];

const RADII = [16, 20, 24, 28, 32];

function randomChoice(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function shuffled(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function generateTreeNames(category, count = 10) {
  const results = new Set();
  const nounsList = NOUNS[category];
  let attempts = 0;
  while (results.size < count && attempts < 300) {
    attempts++;
    const [noun, gender] = randomChoice(nounsList);
    const pattern = randomChoice([1, 2, 3, 4, 5, 6]);
    let name;
    if (pattern === 1) {
      name = noun;
    } else if (pattern === 2) {
      name = `${randomChoice(PERSONAL[gender])} ${noun}`;
    } else if (pattern === 3) {
      name = `${noun} ${randomChoice(SUFFIXES)}`;
    } else if (pattern === 4) {
      name = `${randomChoice(ADJECTIVES[gender])} ${noun}`;
    } else if (pattern === 5) {
      const prefLang = gender === "en" ? "en" : "ru";
      name = `${randomChoice(NEUTRAL_PREFIXES[prefLang])} ${noun}`;
    } else {
      name = `${randomChoice(ADJECTIVES[gender])} ${noun} ${randomChoice(SUFFIXES)}`;
    }
    results.add(name);
  }
  return Array.from(results).sort().slice(0, count);
}

function generateProceduralGlyph(index, fg, accent) {
  const glyphs = [
    `<circle cx="54" cy="54" r="30" stroke="${fg}" stroke-width="3.5" fill="none"/><polygon points="54,28 62,54 54,48 46,54" fill="${accent}"/><polygon points="54,80 62,54 54,60 46,54" fill="${fg}" opacity="0.6"/>`,
    `<polygon points="54,20 62,46 88,54 62,62 54,88 46,62 20,54 46,46" fill="${accent}"/><circle cx="54" cy="54" r="6" fill="${fg}"/>`,
    `<rect x="28" y="28" width="52" height="52" rx="12" stroke="${fg}" stroke-width="3.5" fill="none"/><circle cx="54" cy="54" r="12" stroke="${accent}" stroke-width="3" fill="none"/>`,
    `<path d="M54 22C36 22 22 36 22 54C22 72 36 86 54 86C72 86 86 72 86 54" stroke="${fg}" stroke-width="3.5" stroke-linecap="round" fill="none"/><circle cx="54" cy="54" r="14" fill="${accent}"/>`,
    `<line x1="26" y1="54" x2="82" y2="54" stroke="${fg}" stroke-width="3.5" stroke-linecap="round"/><line x1="54" y1="26" x2="54" y2="82" stroke="${fg}" stroke-width="3.5" stroke-linecap="round"/><circle cx="54" cy="54" r="22" stroke="${accent}" stroke-width="3" fill="none"/>`,
    `<polygon points="54,24 82,78 26,78" stroke="${fg}" stroke-width="3.5" stroke-linejoin="round" fill="none"/><circle cx="54" cy="62" r="8" fill="${accent}"/>`,
    `<path d="M34 74C34 74 38 42 74 34C74 34 70 66 34 74Z" fill="${accent}"/><line x1="34" y1="74" x2="62" y2="46" stroke="${fg}" stroke-width="2.5"/>`,
    `<rect x="26" y="32" width="56" height="46" rx="10" stroke="${fg}" stroke-width="3.5" fill="none"/><line x1="26" y1="46" x2="82" y2="46" stroke="${accent}" stroke-width="3"/><circle cx="42" cy="60" r="3" fill="${fg}"/><circle cx="54" cy="60" r="3" fill="${fg}"/><circle cx="66" cy="60" r="3" fill="${fg}"/>`,
    `<path d="M28 54C28 40 40 28 54 28C68 28 80 40 80 54" stroke="${accent}" stroke-width="3.5" fill="none"/><rect x="24" y="52" width="12" height="24" rx="5" fill="${fg}"/><rect x="72" y="52" width="12" height="24" rx="5" fill="${fg}"/>`,
    `<path d="M54 22L32 32V52C32 68 42 80 54 86C66 80 76 68 76 52V32L54 22Z" stroke="${fg}" stroke-width="3.5" fill="none" stroke-linejoin="round"/><circle cx="54" cy="52" r="8" stroke="${accent}" stroke-width="3" fill="none"/>`,
  ];
  return glyphs[(index - 1) % glyphs.length];
}

function generateVectorDrawablePaths(index, fg, accent) {
  const idx = ((index - 1) % 10) + 1;
  if (idx === 1) {
    return (
      `    <path android:pathData="M 54,24 a 30,30 0 1,0 0.001,0" android:strokeColor="${fg}" android:strokeWidth="3.5" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 54,28 L 62,54 L 54,48 L 46,54 Z" android:fillColor="${accent}" />\n` +
      `    <path android:pathData="M 54,80 L 62,54 L 54,60 L 46,54 Z" android:fillColor="${fg}" android:fillAlpha="0.6" />`
    );
  }
  if (idx === 2) {
    return (
      `    <path android:pathData="M 54,20 L 62,46 L 88,54 L 62,62 L 54,88 L 46,62 L 20,54 L 46,46 Z" android:fillColor="${accent}" />\n` +
      `    <path android:pathData="M 54,48 a 6,6 0 1,0 0.001,0" android:fillColor="${fg}" />`
    );
  }
  if (idx === 3) {
    return (
      `    <path android:pathData="M 40,28 L 68,28 A 12,12 0 0,1 80,40 L 80,68 A 12,12 0 0,1 68,80 L 40,80 A 12,12 0 0,1 28,68 L 28,40 A 12,12 0 0,1 40,28 Z" android:strokeColor="${fg}" android:strokeWidth="3.5" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 54,42 a 12,12 0 1,0 0.001,0" android:strokeColor="${accent}" android:strokeWidth="3" android:fillColor="#00000000" />`
    );
  }
  if (idx === 4) {
    return (
      `    <path android:pathData="M 54,22 C 36,22 22,36 22,54 C 22,72 36,86 54,86 C 72,86 86,72 86,54" android:strokeColor="${fg}" android:strokeWidth="3.5" android:strokeLineCap="round" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 54,40 a 14,14 0 1,0 0.001,0" android:fillColor="${accent}" />`
    );
  }
  if (idx === 5) {
    return (
      `    <path android:pathData="M 26,54 L 82,54" android:strokeColor="${fg}" android:strokeWidth="3.5" android:strokeLineCap="round" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 54,26 L 54,82" android:strokeColor="${fg}" android:strokeWidth="3.5" android:strokeLineCap="round" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 54,32 a 22,22 0 1,0 0.001,0" android:strokeColor="${accent}" android:strokeWidth="3" android:fillColor="#00000000" />`
    );
  }
  if (idx === 6) {
    return (
      `    <path android:pathData="M 54,24 L 82,78 L 26,78 Z" android:strokeColor="${fg}" android:strokeWidth="3.5" android:strokeLineJoin="round" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 54,54 a 8,8 0 1,0 0.001,0" android:fillColor="${accent}" />`
    );
  }
  if (idx === 7) {
    return (
      `    <path android:pathData="M 34,74 C 34,74 38,42 74,34 C 74,34 70,66 34,74 Z" android:fillColor="${accent}" />\n` +
      `    <path android:pathData="M 34,74 L 62,46" android:strokeColor="${fg}" android:strokeWidth="2.5" android:strokeLineCap="round" android:fillColor="#00000000" />`
    );
  }
  if (idx === 8) {
    return (
      `    <path android:pathData="M 36,32 L 72,32 A 10,10 0 0,1 82,42 L 82,68 A 10,10 0 0,1 72,78 L 36,78 A 10,10 0 0,1 26,68 L 26,42 A 10,10 0 0,1 36,32 Z" android:strokeColor="${fg}" android:strokeWidth="3.5" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 26,46 L 82,46" android:strokeColor="${accent}" android:strokeWidth="3" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 42,57 a 3,3 0 1,0 0.001,0" android:fillColor="${fg}" />\n` +
      `    <path android:pathData="M 54,57 a 3,3 0 1,0 0.001,0" android:fillColor="${fg}" />\n` +
      `    <path android:pathData="M 66,57 a 3,3 0 1,0 0.001,0" android:fillColor="${fg}" />`
    );
  }
  if (idx === 9) {
    return (
      `    <path android:pathData="M 28,54 C 28,40 40,28 54,28 C 68,28 80,40 80,54" android:strokeColor="${accent}" android:strokeWidth="3.5" android:fillColor="#00000000" />\n` +
      `    <path android:pathData="M 29,52 L 31,52 A 5,5 0 0,1 36,57 L 36,71 A 5,5 0 0,1 31,76 L 29,76 A 5,5 0 0,1 24,71 L 24,57 A 5,5 0 0,1 29,52 Z" android:fillColor="${fg}" />\n` +
      `    <path android:pathData="M 77,52 L 79,52 A 5,5 0 0,1 84,57 L 84,71 A 5,5 0 0,1 79,76 L 77,76 A 5,5 0 0,1 72,71 L 72,57 A 5,5 0 0,1 77,52 Z" android:fillColor="${fg}" />`
    );
  }
  return (
    `    <path android:pathData="M 54,22 L 32,32 V 52 C 32,68 42,80 54,86 C 66,80 76,68 76,52 V 32 L 54,22 Z" android:strokeColor="${fg}" android:strokeWidth="3.5" android:strokeLineJoin="round" android:fillColor="#00000000" />\n` +
    `    <path android:pathData="M 54,44 a 8,8 0 1,0 0.001,0" android:strokeColor="${accent}" android:strokeWidth="3" android:fillColor="#00000000" />`
  );
}

function writeAndroidIconAssets(idx, bg, fg, accent, drawableDir, mipmapDir, mipmapV26Dir, colorEntries) {
  colorEntries.push(`    <color name="decoy_bg_${idx}">${bg}</color>`);

  const fgVector =
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n' +
    '    android:width="108dp"\n' +
    '    android:height="108dp"\n' +
    '    android:viewportWidth="108"\n' +
    '    android:viewportHeight="108">\n' +
    `${generateVectorDrawablePaths(idx, fg, accent)}\n` +
    "</vector>\n";
  fs.writeFileSync(path.join(drawableDir, `ic_decoy_fg_${idx}.xml`), fgVector, "utf8");

  const adaptiveXml =
    '<?xml version="1.0" encoding="utf-8"?>\n' +
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n' +
    `    <background android:drawable="@color/decoy_bg_${idx}" />\n` +
    `    <foreground android:drawable="@drawable/ic_decoy_fg_${idx}" />\n` +
    "</adaptive-icon>\n";
  fs.writeFileSync(path.join(mipmapV26Dir, `ic_decoy_${idx}.xml`), adaptiveXml, "utf8");
  fs.writeFileSync(path.join(mipmapDir, `ic_decoy_${idx}.xml`), adaptiveXml, "utf8");
}

function escapeAndroidString(label) {
  return String(label).replaceAll("&", "&amp;").replaceAll("'", "\\'");
}

function main() {
  const __filename = fileURLToPath(import.meta.url);
  const root = path.dirname(path.dirname(__filename));

  const staticDecoyDir = path.join(root, "static", "decoy");
  fs.mkdirSync(staticDecoyDir, { recursive: true });

  const libCamoDir = path.join(root, "src", "lib", "camouflage");
  fs.mkdirSync(libCamoDir, { recursive: true });

  const androidResDir = path.join(root, "src-tauri", "gen", "android", "app", "src", "main", "res");
  const valuesDir = path.join(androidResDir, "values");
  const drawableDir = path.join(androidResDir, "drawable");
  const mipmapDir = path.join(androidResDir, "mipmap");
  const mipmapV26Dir = path.join(androidResDir, "mipmap-anydpi-v26");

  for (const fname of fs.readdirSync(staticDecoyDir)) {
    if (fname.endsWith(".png")) {
      try {
        fs.unlinkSync(path.join(staticDecoyDir, fname));
      } catch {
        // ignore cleanup error
      }
    }
  }

  const hasAndroidRes = fs.existsSync(androidResDir);
  if (hasAndroidRes) {
    fs.mkdirSync(valuesDir, { recursive: true });
    fs.mkdirSync(drawableDir, { recursive: true });
    fs.mkdirSync(mipmapDir, { recursive: true });
    fs.mkdirSync(mipmapV26Dir, { recursive: true });

    for (const folder of fs.readdirSync(androidResDir)) {
      if (folder.startsWith("mipmap-") && folder !== "mipmap-anydpi-v26") {
        const targetFolder = path.join(androidResDir, folder);
        if (fs.statSync(targetFolder).isDirectory()) {
          for (const fname of fs.readdirSync(targetFolder)) {
            if (fname.startsWith("ic_decoy_") && fname.endsWith(".png")) {
              try {
                fs.unlinkSync(path.join(targetFolder, fname));
              } catch {
                // ignore cleanup error
              }
            }
          }
        }
      }
    }
  }

  const args = process.argv.slice(2);
  const forceRegenerate = args.includes("--regenerate") || args.includes("--force");
  const existingManifestPath = [
    path.join(libCamoDir, "decoys.json"),
    path.join(staticDecoyDir, "decoys.json"),
  ].find((p) => fs.existsSync(p));

  let iconsMeta = [];
  const colorEntries = [];
  let categoriesMeta = {};
  const xmlStrings = [];

  if (existingManifestPath && !forceRegenerate) {
    const data = JSON.parse(fs.readFileSync(existingManifestPath, "utf8"));
    iconsMeta = (data.icons ?? []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    categoriesMeta = data.categories ?? {};

    for (const ic of iconsMeta) {
      const idx = ic.index;
      const svgFilename = `decoy_${idx}.svg`;
      fs.writeFileSync(path.join(staticDecoyDir, svgFilename), ic.svgContent, "utf8");

      if (hasAndroidRes) {
        writeAndroidIconAssets(idx, ic.bg, ic.fg, ic.accent, drawableDir, mipmapDir, mipmapV26Dir, colorEntries);
      }
    }

    const allItems = Object.values(categoriesMeta).flat();
    allItems.sort((a, b) => (a.aliasIndex ?? 0) - (b.aliasIndex ?? 0));
    for (const item of allItems) {
      xmlStrings.push(`    <string name="decoy_label_${item.aliasIndex}">${escapeAndroidString(item.label)}</string>`);
    }
  } else {
    const shuffledPalettes = shuffled(PALETTES);

    for (let idx = 1; idx <= 10; idx++) {
      const pal = shuffledPalettes[(idx - 1) % shuffledPalettes.length];
      const rx = randomChoice(RADII);
      const { bg, fg, accent } = pal;

      const glyphSvg = generateProceduralGlyph(idx, fg, accent);
      const svgContent =
        `<svg width="108" height="108" viewBox="0 0 108 108" fill="none" xmlns="http://www.w3.org/2000/svg">\n` +
        `  <rect width="108" height="108" rx="${rx}" fill="${bg}"/>\n` +
        `  ${glyphSvg}\n` +
        `</svg>`;

      const svgFilename = `decoy_${idx}.svg`;
      fs.writeFileSync(path.join(staticDecoyDir, svgFilename), svgContent, "utf8");

      if (hasAndroidRes) {
        writeAndroidIconAssets(idx, bg, fg, accent, drawableDir, mipmapDir, mipmapV26Dir, colorEntries);
      }

      iconsMeta.push({
        index: idx,
        bg,
        fg,
        accent,
        svg: `decoy/${svgFilename}`,
        svgContent,
      });
    }

    const categoriesList = ["calculator", "notes", "todo", "converter"];
    let aliasIndex = 1;

    for (const cat of categoriesList) {
      const names = generateTreeNames(cat, 10);
      const catItems = [];
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        const iconIdx = (i % 10) + 1;
        catItems.push({
          aliasIndex,
          iconIndex: iconIdx,
          label: name,
        });
        xmlStrings.push(`    <string name="decoy_label_${aliasIndex}">${escapeAndroidString(name)}</string>`);
        aliasIndex++;
      }
      categoriesMeta[cat] = catItems;
    }
  }

  if (fs.existsSync(valuesDir)) {
    const xmlContent = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n' + xmlStrings.join("\n") + "\n</resources>\n";
    fs.writeFileSync(path.join(valuesDir, "decoy_strings.xml"), xmlContent, "utf8");

    const colorsContent = '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n' + colorEntries.join("\n") + "\n</resources>\n";
    fs.writeFileSync(path.join(valuesDir, "decoy_colors.xml"), colorsContent, "utf8");
  }

  const fullManifest = {
    icons: iconsMeta,
    categories: categoriesMeta,
  };
  const manifestJsonStr = JSON.stringify(fullManifest, null, 2);

  fs.writeFileSync(path.join(staticDecoyDir, "decoys.json"), manifestJsonStr, "utf8");
  fs.writeFileSync(path.join(libCamoDir, "decoys.json"), manifestJsonStr, "utf8");
}

main();
