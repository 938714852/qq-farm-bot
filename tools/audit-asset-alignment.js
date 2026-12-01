#!/usr/bin/env node
/**
 * 官方资源对齐体检（只读）
 *
 * 回答一个问题：**当前仓库的「名称 + 贴图」和官方配置之间还差什么？**
 *
 * 检查三类主体：
 *   1. EventPlants.json  —— 活动 / 节令作物（限时作物都走这里）
 *   2. Plant.json        —— 常驻作物主表
 *   3. ItemInfo.json     —— 道具名称与图标来源
 * 以及贴图目录 seed_images_named/seed_images/<id>.png 的覆盖情况。
 *
 * 用法：
 *   node tools/audit-asset-alignment.js            # 人读报告
 *   node tools/audit-asset-alignment.js --json      # 机器可读，给脚本用
 *   node tools/audit-asset-alignment.js --strict    # 有缺口时退出码 1（可进 CI）
 *   node tools/audit-asset-alignment.js --only event # 只看活动作物
 *
 * 退出码：0 = 无缺口（或未开 --strict），1 = 有缺口且开了 --strict，2 = 环境错误。
 *
 * 只读：本脚本不写任何文件，不修改配置。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CFG_DIR = path.join(ROOT, 'core', 'src', 'gameConfig');
const IMG_DIR = path.join(CFG_DIR, 'seed_images_named', 'seed_images');

const argv = process.argv.slice(2);
const AS_JSON = argv.includes('--json');
const STRICT = argv.includes('--strict');
const ONLY = (() => {
    const i = argv.indexOf('--only');
    if (i === -1) return '';
    const v = (argv[i + 1] || '').toLowerCase();
    if (!['event', 'plant', 'item'].includes(v)) die(`--only 只接受 event / plant / item，收到: ${v}`);
    return v;
})();

function die(msg) {
    console.error(`[audit] ${msg}`);
    process.exit(2);
}

function readJson(file) {
    if (!fs.existsSync(file)) die(`缺少配置文件: ${path.relative(ROOT, file)}`);
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    try {
        return JSON.parse(raw);
    } catch (e) {
        die(`解析失败 ${path.relative(ROOT, file)}: ${e.message}`);
    }
}

// ---------------------------------------------------------------------------
// 载入
// ---------------------------------------------------------------------------
const itemInfo = readJson(path.join(CFG_DIR, 'ItemInfo.json'));
const plantConfig = readJson(path.join(CFG_DIR, 'Plant.json'));
const eventPath = path.join(CFG_DIR, 'EventPlants.json');
const eventPlants = fs.existsSync(eventPath) ? readJson(eventPath) : [];

if (!Array.isArray(itemInfo) || !Array.isArray(plantConfig)) die('ItemInfo.json / Plant.json 顶层必须是数组');

const itemMap = new Map();
for (const it of itemInfo) {
    const id = Number(it && it.id) || 0;
    if (id > 0) itemMap.set(id, it);
}

const pngSet = new Set();
if (fs.existsSync(IMG_DIR)) {
    for (const f of fs.readdirSync(IMG_DIR)) {
        if (/^[1-9]\d*\.png$/.test(f)) pngSet.add(Number(f.slice(0, -4)));
    }
} else {
    die(`缺少贴图目录: ${path.relative(ROOT, IMG_DIR)}`);
}

const hasPng = id => pngSet.has(Number(id) || 0);
const itemName = id => {
    const it = itemMap.get(Number(id) || 0);
    return it ? String(it.name || '').trim() : '';
};

// ---------------------------------------------------------------------------
// 命名规则（官方 Crop_<n> 体系）
//   作物 1020000+n / 种子 20000+n / 果实 40000+n / 黄金果实 1040000+n / 黄金作物 1120000+n
// ---------------------------------------------------------------------------
const CROP_BASE = 1020000;
const GOLDEN_FRUIT_OFFSET = 20000;   // 1040000 - 1020000
const GOLDEN_PLANT_OFFSET = 100000;  // 1120000 - 1020000

function parseGoldenPlantId(mutantEffectPlant) {
    // 形如 "5:1120435:1" → 5 是黄金变异，第二段是黄金作物 ID
    const m = String(mutantEffectPlant || '').match(/^\s*\d+\s*:\s*(\d+)/);
    const id = m ? Number(m[1]) : 0;
    return id > 0 ? id : 0;
}

// ---------------------------------------------------------------------------
// 检查
// ---------------------------------------------------------------------------
const issues = [];   // { level, area, id, kind, detail }
const addIssue = (level, area, id, kind, detail) => issues.push({ level, area, id, kind, detail });

const stats = {
    itemInfo: itemMap.size,
    plant: plantConfig.length,
    eventPlant: Array.isArray(eventPlants) ? eventPlants.length : 0,
    png: pngSet.size,
};

// 1) 活动作物：三件套 + 名称 + 黄金版
const eventDetail = [];
for (const raw of eventPlants) {
    const plantId = Number(raw && raw.id) || 0;
    if (plantId <= 0) { addIssue('error', 'event', 0, 'bad-row', '一行活动作物缺少 id'); continue; }
    const seedId = Number(raw.seed_id) || 0;
    const fruitId = Number(raw.fruit_id) || 0;
    const name = String(raw.name || '').trim();
    const assetName = String(raw.asset_name || '').trim();
    const goldenPlantId = parseGoldenPlantId(raw.mutant_effect_plant);
    const goldenFruitId = goldenPlantId > 0 ? goldenPlantId - CROP_BASE + GOLDEN_FRUIT_OFFSET : 0;

    const row = {
        plantId, seedId, fruitId, name, assetName,
        png: { plant: hasPng(plantId), seed: hasPng(seedId), fruit: hasPng(fruitId) },
        golden: goldenPlantId
            ? { plantId: goldenPlantId, fruitId: goldenFruitId, plant: hasPng(goldenPlantId), fruit: hasPng(goldenFruitId) }
            : null,
        itemName: { seed: itemName(seedId), fruit: itemName(fruitId) },
        gaps: [],
    };

    // Plant_<id> 这类是特殊玩法植物（玩偶 / 云朵），官方本身就不发种子，
    // 只能通过活动玩法获得，不会被种出来 —— 不能当成缺口。
    const isSpecialPlant = assetName.startsWith('Plant_');
    row.special = isSpecialPlant;

    if (!name) { row.gaps.push('name'); addIssue('error', 'event', plantId, 'missing-name', 'EventPlants 缺 name'); }
    if (!seedId) {
        if (isSpecialPlant) addIssue('info', 'event', plantId, 'no-seed-by-design', '特殊玩法植物，官方无 seed_id（正常）');
        else { row.gaps.push('seed_id'); addIssue('error', 'event', plantId, 'missing-seed', 'Crop_ 系作物缺 seed_id，无法进背包/自动种植'); }
    }
    if (!fruitId) { row.gaps.push('fruit_id'); addIssue('error', 'event', plantId, 'missing-fruit', '缺 fruit_id'); }
    if (!String(raw.grow_phases || '').trim()) {
        addIssue('info', 'event', plantId, 'no-grow-phases', '缺 grow_phases，生长阶段会退化成官方六段兜底');
    }
    if (!assetName) { row.gaps.push('asset_name'); addIssue('warn', 'event', plantId, 'missing-asset-name', '缺 asset_name，贴图只能靠 id 猜'); }

    // 作物本身定名（Plant 侧）
    if (!name) { /* 已记 */ }

    // 道具侧名称：种子/果实应能在 ItemInfo 查到，否则背包会显示「物品40307」
    if (seedId && !row.itemName.seed) addIssue('warn', 'event', seedId, 'item-no-name', `种子 ${seedId} 不在 ItemInfo.json（兜底表 activity-crops.ts 是否要补）`);
    if (fruitId && !row.itemName.fruit) addIssue('warn', 'event', fruitId, 'item-no-name', `果实 ${fruitId} 不在 ItemInfo.json（兜底表 activity-crops.ts 是否要补）`);

    // 贴图三件套
    if (!row.png.plant) { row.gaps.push('png:plant'); addIssue('error', 'event', plantId, 'missing-png', `缺 ${plantId}.png（作物图）`); }
    if (seedId && !row.png.seed) { row.gaps.push('png:seed'); addIssue('error', 'event', seedId, 'missing-png', `缺 ${seedId}.png（种子图）`); }
    if (fruitId && !row.png.fruit) { row.gaps.push('png:fruit'); addIssue('error', 'event', fruitId, 'missing-png', `缺 ${fruitId}.png（果实图）`); }

    // 黄金版（超变）—— 缺了只是少一个展示态，不影响种植
    if (row.golden) {
        if (!itemMap.has(row.golden.plantId)) addIssue('info', 'event', row.golden.plantId, 'golden-no-item', `黄金作物 ${row.golden.plantId} 不在 ItemInfo（仅影响名称，按命名规则推导）`);
        if (!row.golden.plant) addIssue('info', 'event', row.golden.plantId, 'golden-no-png', `缺 ${row.golden.plantId}.png（黄金作物图，可由果实图调色生成）`);
        if (!row.golden.fruit) addIssue('info', 'event', row.golden.fruitId, 'golden-no-png', `缺 ${row.golden.fruitId}.png（黄金果实图，可由果实图调色生成）`);
    }

    eventDetail.push(row);
}

// 2) 主表作物：seed / fruit / plant 三张图 + 种子名
const plantGaps = [];
for (const p of plantConfig) {
    const plantId = Number(p && p.id) || 0;
    const seedId = Number(p && p.seed_id) || 0;
    const fruitId = Number(p && p.fruit && p.fruit.id) || 0;
    const name = String(p && p.name || '').trim();
    if (plantId <= 0) continue;

    const missing = [];
    if (!hasPng(plantId)) missing.push(`${plantId}.png(作物)`);
    if (seedId && !hasPng(seedId)) missing.push(`${seedId}.png(种子)`);
    if (fruitId && !hasPng(fruitId)) missing.push(`${fruitId}.png(果实)`);

    if (missing.length) {
        plantGaps.push({ plantId, seedId, fruitId, name, missing });
        addIssue('warn', 'plant', plantId, 'missing-png', `${name || plantId} 缺 ${missing.join(' / ')}`);
    }
    if (seedId && !itemName(seedId)) {
        addIssue('warn', 'plant', seedId, 'item-no-name', `种子 ${seedId} 不在 ItemInfo.json`);
    }
}

// 3) 道具：种子/果实类型缺图（活动货币也算）
const itemGaps = [];
for (const [id, it] of itemMap) {
    const type = Number(it.type) || 0;
    if (type !== 5 && type !== 6 && type !== 17) continue;
    if (!hasPng(id)) {
        itemGaps.push({ id, type, name: String(it.name || '') });
        addIssue('info', 'item', id, 'missing-png', `type=${type} ${it.name} 无 ${id}.png`);
    }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------
const count = (area, level) => issues.filter(i => (!area || i.area === area) && (!level || i.level === level)).length;

if (AS_JSON) {
    const payload = {
        generatedAt: new Date().toISOString(),
        stats,
        summary: {
            error: count(null, 'error'),
            warn: count(null, 'warn'),
            info: count(null, 'info'),
        },
        issues,
        eventPlants: eventDetail,
        plantGaps,
        itemGaps,
    };
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
} else {
    const line = (s = '') => console.log(s);
    line('官方资源对齐体检  ' + new Date().toLocaleString('zh-CN', { hour12: false }));
    line(`配置：ItemInfo ${stats.itemInfo} / Plant ${stats.plant} / EventPlants ${stats.eventPlant} / PNG ${stats.png}`);
    line();

    const showEvent = !ONLY || ONLY === 'event';
    const showPlant = !ONLY || ONLY === 'plant';
    const showItem = !ONLY || ONLY === 'item';

    if (showEvent) {
        line(`[1] 活动作物 EventPlants.json —— ${eventDetail.length} 条`);
        const bad = eventDetail.filter(r => r.gaps.length);
        if (!bad.length) {
            line('    ✅ 全部有名称 + 种子/果实/作物三件套贴图');
        } else {
            for (const r of bad) {
                line(`    ❌ ${r.plantId} ${r.name || '(无名)'}  ${r.assetName || '(无 asset_name)'}`);
                line(`       缺：${r.gaps.join(', ')}`);
            }
        }
        const goldenTodo = issues.filter(i => i.area === 'event' && i.kind.startsWith('golden-'));
        if (goldenTodo.length) line(`    ℹ️ 黄金/超变版待补：${goldenTodo.length} 项（只影响展示）`);
        line();
    }

    if (showPlant) {
        line(`[2] 主表作物 Plant.json —— ${plantConfig.length} 条`);
        if (!plantGaps.length) line('    ✅ 三张图齐全');
        else {
            line(`    ⚠️ ${plantGaps.length} 个作物缺图：`);
            for (const g of plantGaps.slice(0, 15)) line(`       ${g.plantId} ${g.name} → ${g.missing.join(' / ')}`);
            if (plantGaps.length > 15) line(`       ... 其余 ${plantGaps.length - 15} 个见 --json`);
        }
        line();
    }

    if (showItem) {
        line(`[3] 种子/果实道具图 —— ${itemGaps.length} 个 type=5/6/17 缺图`);
        for (const g of itemGaps.slice(0, 15)) line(`       ${g.id} (type ${g.type}) ${g.name}`);
        if (itemGaps.length > 15) line(`       ... 其余 ${itemGaps.length - 15} 个见 --json`);
        line();
    }

    line('—— 汇总 ——');
    line(`  error ${count(null, 'error')}    warn ${count(null, 'warn')}    info ${count(null, 'info')}`);
    if (count(null, 'error')) {
        line('  有 error 说明会出现「植物1020307」这类裸 ID，必须先补齐。');
    }
    line('  详细清单：node tools/audit-asset-alignment.js --json');
}

process.exit(STRICT && count(null, 'error') > 0 ? 1 : 0);
