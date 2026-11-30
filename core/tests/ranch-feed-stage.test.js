const assert = require('node:assert/strict');
const test = require('node:test');

const {
    RANCH_NEAR_HARVEST_MS, RANCH_FEED_WINDOW_MAX_MINUTES, normalizeRanchSetting, ranchFeedRule, ranchFeedRuleKey,
    ranchFeedRuleText, ranchMatchesFeedStage, ranchStageEnterAtMs, ranchStageLengthMs, ranchFeedWindowMs,
} = require('../dist/config/ranch-automation');

const MINUTE = 60_000;
const NOW = 1_700_000_000_000;

/** 构造一只动物：ready 时间都是相对 NOW 的分钟数。 */
function animal(stage, ready, extra = {}) {
    return {
        animal_id: 40301, stage, can_feed: true, limited_can_used: false,
        infant_ready_at_ms: NOW + (ready.infant ?? -600) * MINUTE,
        grow_ready_at_ms: NOW + (ready.grow ?? -600) * MINUTE,
        produce_ready_at_ms: NOW + (ready.produce ?? -600) * MINUTE,
        mature_ready_at_ms: NOW + (ready.mature ?? 600) * MINUTE,
        ...extra,
    };
}

const rule = (stage, goalStage = 0, windowMinutes = 0) => ({ stage, goalStage, windowMs: windowMinutes * MINUTE, windowMode: 'minutes', windowRatio: 0 });
const ratioRule = (stage, goalStage, percent) => ({ stage, goalStage, windowMs: 0, windowMode: 'stage_ratio', windowRatio: percent / 100 });

test('进入目标阶段的时刻按「第 n 阶段在 deadlines[n-1] 结束」取值', () => {
    const a = animal(3, { grow: -90, produce: 8, mature: 40 });
    assert.equal(ranchStageEnterAtMs(a, 2), a.infant_ready_at_ms);
    assert.equal(ranchStageEnterAtMs(a, 3), a.grow_ready_at_ms);
    assert.equal(ranchStageEnterAtMs(a, 4), a.produce_ready_at_ms);
    assert.equal(ranchStageEnterAtMs(a, 5), a.mature_ready_at_ms);
    assert.equal(ranchStageEnterAtMs(a, 1), 0);
});

test('距成熟期（进入成熟期）N 分钟内才喂普通罐头', () => {
    const within = rule('stage_within', 4, 10);
    assert.equal(ranchMatchesFeedStage(animal(3, { produce: 5 }), within, NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(3, { produce: 10 }), within, NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(3, { produce: 11 }), within, NOW), false);
    // 已经在生产期末尾之外 / 阶段不对都不喂
    assert.equal(ranchMatchesFeedStage(animal(3, { produce: -1 }), within, NOW), false);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 5, produce: 5 }), within, NOW), false);
    assert.equal(ranchMatchesFeedStage(animal(4, { mature: 5 }), within, NOW), false);
});

test('距生产期（进入生产期）N 分钟内才喂有机罐头', () => {
    const within = rule('stage_within', 3, 30);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 20 }), within, NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 31 }), within, NOW), false);
    assert.equal(ranchMatchesFeedStage(animal(3, { produce: 20 }), within, NOW), false);
});

test('旧值语义保持不变：near_harvest 固定 10 分钟、to_production 看整个成长期、any 全放行', () => {
    const nearHarvest = rule('near_harvest');
    assert.equal(ranchMatchesFeedStage(animal(4, { mature: 5 }), nearHarvest, NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(4, { mature: 11 }), nearHarvest, NOW), false);
    assert.equal(RANCH_NEAR_HARVEST_MS, 10 * MINUTE);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 999 }), rule('to_production'), NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(1, {}), rule('to_production'), NOW), false);
    assert.equal(ranchMatchesFeedStage(animal(1, {}), rule('any'), NOW), true);
});

test('配置解析：stage_within 用可配窗口，near_harvest 仍用固定 10 分钟', () => {
    const resolved = ranchFeedRule({ ranch_feed_normal_stage: 'stage_within', ranch_feed_normal_goal_stage: 4, ranch_feed_normal_window_minutes: 15 }, 'normal');
    assert.deepEqual([resolved.stage, resolved.goalStage, resolved.windowMs], ['stage_within', 4, 15 * MINUTE]);
    assert.equal(ranchFeedRuleText(resolved), '距进入成熟期 15 分钟内');

    const legacy = ranchFeedRule({ ranch_feed_organic_stage: 'near_harvest', ranch_feed_organic_window_minutes: 45 }, 'organic');
    assert.equal(legacy.windowMs, RANCH_NEAR_HARVEST_MS, '旧时机不吃新窗口');

    // 缺省时退回 any，不会因为少字段抛出
    assert.equal(ranchFeedRule({}, 'normal').stage, 'any');
    assert.equal(ranchFeedRuleKey(resolved), 'stage_within:4:900000:minutes:0');

    // 占比口径：windowMs 被忽略，文字走百分比
    const byRatio = ranchFeedRule({
        ranch_feed_organic_stage: 'stage_within', ranch_feed_organic_goal_stage: 3,
        ranch_feed_organic_window_mode: 'stage_ratio', ranch_feed_organic_window_percent: 100,
    }, 'organic');
    assert.deepEqual([byRatio.windowMode, byRatio.windowRatio], ['stage_ratio', 1]);
    assert.equal(ranchFeedRuleText(byRatio), '进入生产期前整个阶段');
    assert.equal(ranchFeedRuleText(ratioRule('stage_within', 4, 50)), '进入成熟期前 50% 阶段内');
    // 固定分钟进整小时时用「小时」文案
    assert.equal(ranchFeedRuleText(rule('stage_within', 4, 360)), '距进入成熟期 6 小时内');
});

test('按阶段占比：100% = 整个阶段（一进入该阶段就喂），50% = 阶段过半后', () => {
    // 生产期全长 60 分钟：grow_ready 在 100 分钟前，produce_ready 在 40 分钟后。
    const a = animal(3, { grow: -100, produce: 40, mature: 200 });
    assert.equal(ranchStageLengthMs(a, 4), 140 * MINUTE, '阶段全长 = enterAt(4) - enterAt(3)');

    const full = ratioRule('stage_within', 4, 100);
    assert.equal(ranchFeedWindowMs(a, full), 140 * MINUTE);
    // 剩余 40 分钟 ≤ 全长 140 分钟 → 命中
    assert.equal(ranchMatchesFeedStage(a, full, NOW), true);

    const half = ratioRule('stage_within', 4, 50);
    assert.equal(ranchFeedWindowMs(a, half), 70 * MINUTE);
    assert.equal(ranchMatchesFeedStage(a, half, NOW), true, '剩 40 分钟在半程 70 分钟内');

    // 剩余 110 分钟、阶段全长 210 分钟：半程 105，110 > 105 → 不喂
    assert.equal(ranchMatchesFeedStage(animal(3, { grow: -100, produce: 110 }), half, NOW), false);
    // 阶段刚进入（剩余 200 / 全长 300，半程 150）→ 不喂
    assert.equal(ranchMatchesFeedStage(animal(3, { grow: -100, produce: 200 }), half, NOW), false);
    // 半程但阶段不对
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 40 }), half, NOW), false);
});

test('占比模式在时间戳缺失时退回配置表的名义阶段时长', () => {
    // 目标阶段 2（进入成长期）：第 1 阶段起点协议不给，只能用配置 infant_sec。
    const a = animal(2, { infant: 0, grow: 30, produce: 90, mature: 200 }, { animal_id: 60001, stage: 1 });
    const lengthMs = ranchStageLengthMs(a, 2);
    assert.ok(lengthMs > 0, '应能拿到名义时长兜底');
    // 60001 鸡 infant_sec=4 秒
    assert.equal(lengthMs, 4_000);
});

test('固定分钟上限放宽到 1440，占比 1–100 可配', () => {
    assert.equal(RANCH_FEED_WINDOW_MAX_MINUTES, 1440);
    assert.equal(normalizeRanchSetting('ranch_feed_normal_window_minutes', 720), 720);
    assert.equal(normalizeRanchSetting('ranch_feed_normal_window_minutes', 1440), 1440);
    assert.throws(() => normalizeRanchSetting('ranch_feed_normal_window_minutes', 1441), /1–1440/);
    assert.equal(normalizeRanchSetting('ranch_feed_normal_window_mode', 'stage_ratio'), 'stage_ratio');
    assert.throws(() => normalizeRanchSetting('ranch_feed_normal_window_mode', 'percent'), /窗口口径/);
    assert.equal(normalizeRanchSetting('ranch_feed_normal_window_percent', 50), 50);
    for (const bad of [0, 101, 2.5]) {
        assert.throws(() => normalizeRanchSetting('ranch_feed_organic_window_percent', bad), /1–100/);
    }
});

test('配置校验：目标阶段只能是 2–5，窗口分钟数上限放开', () => {
    assert.equal(normalizeRanchSetting('ranch_feed_normal_goal_stage', 4), 4);
    assert.equal(normalizeRanchSetting('ranch_feed_organic_goal_stage', '3'), 3);
    for (const bad of [1, 6, 0]) {
        assert.throws(() => normalizeRanchSetting('ranch_feed_normal_goal_stage', bad), /目标阶段/);
    }
    assert.equal(normalizeRanchSetting('ranch_feed_normal_window_minutes', 10), 10);
    for (const bad of [0, 2.5]) {
        assert.throws(() => normalizeRanchSetting('ranch_feed_organic_window_minutes', bad), /1–1440/);
    }
    assert.throws(() => normalizeRanchSetting('ranch_feed_normal_stage', 'near_mature'), /使用时机/);
    assert.equal(normalizeRanchSetting('ranch_feed_normal_stage', 'stage_within'), 'stage_within');
});

test('新增配置键在账号配置白名单内并可往返保存', () => {
    const { DEFAULT_ACCOUNT_CONFIG, normalizeAccountConfig } = require('../dist/models/store/shared-state');
    for (const key of ['ranch_feed_normal_goal_stage', 'ranch_feed_normal_window_minutes', 'ranch_feed_normal_window_mode', 'ranch_feed_normal_window_percent', 'ranch_feed_organic_goal_stage', 'ranch_feed_organic_window_minutes', 'ranch_feed_organic_window_mode', 'ranch_feed_organic_window_percent']) {
        assert.ok(Object.hasOwn(DEFAULT_ACCOUNT_CONFIG.automation, key), `${key} 应进入默认配置（否则保存时会被白名单丢弃）`);
    }
    // 默认口径：普通罐头等进入成熟期、有机罐头等进入生产期。
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_normal_stage, 'stage_within');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_normal_goal_stage, 4);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_organic_stage, 'stage_within');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_organic_goal_stage, 3);

    const cfg = normalizeAccountConfig({
        automation: { ranch_feed_normal_goal_stage: 5, ranch_feed_organic_window_minutes: 45, ranch_feed_organic_stage: 'stage_within' },
    });
    assert.equal(cfg.automation.ranch_feed_normal_goal_stage, 5);
    assert.equal(cfg.automation.ranch_feed_organic_window_minutes, 45);
    assert.equal(cfg.automation.ranch_feed_organic_stage, 'stage_within');
});
