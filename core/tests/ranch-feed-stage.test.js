const assert = require('node:assert/strict');
const test = require('node:test');

const {
    RANCH_NEAR_HARVEST_MS, RANCH_FEED_WINDOW_MAX_MINUTES, normalizeRanchSetting, ranchFeedRule, ranchFeedRuleKey,
    ranchFeedRuleText, ranchMatchesFeedStage, ranchStageEnterAtMs, ranchStageLengthMs, ranchStageSpanMs, ranchFeedWindowMs,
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

test('用户口径：距下一次生产 / 下一次收获还剩 1 小时内才喂', () => {
    // 成长期剩 60 分钟进生产期：有机罐头 60 分钟窗口命中，剩 61 分钟不命中。
    const toProduce = rule('stage_within', 3, 60);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 59 }), toProduce, NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 60 }), toProduce, NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 61 }), toProduce, NOW), false);
    // 成熟期剩 60 分钟可收获：普通罐头 60 分钟窗口命中。
    const toHarvest = rule('stage_within', 5, 60);
    assert.equal(ranchMatchesFeedStage(animal(4, { mature: 30 }), toHarvest, NOW), true);
    assert.equal(ranchMatchesFeedStage(animal(4, { mature: 90 }), toHarvest, NOW), false);
    // 已经能产 / 能收的先交给生产、收获，不烧罐头。
    assert.equal(ranchMatchesFeedStage(animal(4, { mature: 30 }, { can_harvest: true }), toHarvest, NOW), false);
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 30 }, { can_deliver: true }), toProduce, NOW), false);
    // 阶段不匹配：已经在生产期的，不会再被「催生产」规则抓到。
    assert.equal(ranchMatchesFeedStage(animal(3, { produce: 30 }), toProduce, NOW), false);
});

test('配置解析：stage_within 用可配窗口，near_harvest 仍用固定 10 分钟', () => {
    const resolved = ranchFeedRule({ ranch_feed_normal_stage: 'stage_within', ranch_feed_normal_goal_stage: 5, ranch_feed_normal_window_minutes: 15 }, 'normal');
    assert.deepEqual([resolved.stage, resolved.goalStage, resolved.windowMs], ['stage_within', 5, 15 * MINUTE]);
    assert.equal(ranchFeedRuleText(resolved), '距下一次收获 15 分钟内');

    const legacy = ranchFeedRule({ ranch_feed_organic_stage: 'near_harvest', ranch_feed_organic_window_minutes: 45 }, 'organic');
    assert.equal(legacy.windowMs, RANCH_NEAR_HARVEST_MS, '旧时机不吃新窗口');

    // 缺省时退回 any，不会因为少字段抛出
    assert.equal(ranchFeedRule({}, 'normal').stage, 'any');
    assert.equal(ranchFeedRuleKey(resolved), 'stage_within:5:900000:minutes:0');

    // 占比口径：windowMs 被忽略，文字走百分比
    const byRatio = ranchFeedRule({
        ranch_feed_organic_stage: 'stage_within', ranch_feed_organic_goal_stage: 3,
        ranch_feed_organic_window_mode: 'stage_ratio', ranch_feed_organic_window_percent: 100,
    }, 'organic');
    assert.deepEqual([byRatio.windowMode, byRatio.windowRatio], ['stage_ratio', 1]);
    assert.equal(ranchFeedRuleText(byRatio), '下一次生产前的整个阶段');
    assert.equal(ranchFeedRuleText(ratioRule('stage_within', 5, 50)), '下一次收获前 50% 阶段内');
    // 固定分钟进整小时时用「小时」文案
    assert.equal(ranchFeedRuleText(rule('stage_within', 5, 360)), '距下一次收获 6 小时内');
    assert.equal(ranchFeedRuleText(rule('stage_within', 3, 60)), '距下一次生产 1 小时内');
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

test('进入目标阶段后：窗口从进入时刻往后算，能生产 / 能收获的不喂', () => {
    // 生产期：30 分钟前进来的，还有 60 分钟才结束。
    const entering = animal(3, { grow: -30, produce: 60, mature: 300 });
    assert.equal(ranchMatchesFeedStage(entering, rule('stage_after', 3, 60), NOW), true, '进来 30 分钟，窗口 60 分钟');
    assert.equal(ranchMatchesFeedStage(entering, rule('stage_after', 3, 10), NOW), false, '窗口 10 分钟已过');

    const whole = rule('stage_after', 3, 0);
    assert.equal(ranchMatchesFeedStage(entering, whole, NOW), true, '窗口 0 = 整段');
    assert.equal(ranchMatchesFeedStage({ ...entering, can_deliver: true }, whole, NOW), false, '能生产就不喂');
    assert.equal(ranchMatchesFeedStage({ ...entering, can_harvest: true }, whole, NOW), false, '能收获就不喂');
    assert.equal(ranchMatchesFeedStage(animal(2, { grow: 10 }), whole, NOW), false, '还没进入生产期');
    assert.equal(ranchMatchesFeedStage(animal(4, { mature: 10 }), whole, NOW), false, '阶段不对');
});

test('进入目标阶段后的占比窗口按目标阶段本体时长折算', () => {
    // 生产期本体全长 = produce_ready - grow_ready = 60 + 120 = 180 分钟（不是前一阶段）。
    const a = animal(3, { grow: -60, produce: 120, mature: 400 });
    assert.equal(ranchStageSpanMs(a, 3), 180 * MINUTE);

    const half = ratioRule('stage_after', 3, 50);
    assert.equal(ranchFeedWindowMs(a, half), 90 * MINUTE);
    assert.equal(ranchMatchesFeedStage(a, half, NOW), true, '已进 60 分钟 < 半程 90 分钟');
    assert.equal(ranchMatchesFeedStage(animal(3, { grow: -120, produce: 60, mature: 400 }), half, NOW), false, '已进 120 分钟 > 半程');

    assert.equal(ranchFeedRuleText(ratioRule('stage_after', 3, 100)), '生产期整段加速');
    assert.equal(ranchFeedRuleText(ratioRule('stage_after', 3, 50)), '进入生产期后前 50% 阶段内');
    assert.equal(ranchFeedRuleText(rule('stage_after', 3, 30)), '进入生产期后 30 分钟内');
    assert.equal(ranchFeedRuleText(rule('stage_after', 3, 120)), '进入生产期后 2 小时内');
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
    // 占比放开到任意小数，便于按分数折算（3/8 = 37.5%）。
    assert.equal(normalizeRanchSetting('ranch_feed_normal_window_percent', 37.5), 37.5);
    assert.equal(normalizeRanchSetting('ranch_feed_organic_window_percent', 33.333), 33.33);
    for (const bad of [0, 101, -5]) {
        assert.throws(() => normalizeRanchSetting('ranch_feed_organic_window_percent', bad), /占比/);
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
    // 默认口径：两种罐头都是「快到点才喂」——普通催收获、有机催生产，窗口 60 分钟。
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_normal_stage, 'stage_within');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_normal_goal_stage, 5);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_normal_window_mode, 'minutes');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_normal_window_minutes, 60);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_organic_stage, 'stage_within');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_organic_goal_stage, 3);
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_organic_window_mode, 'minutes');
    assert.equal(DEFAULT_ACCOUNT_CONFIG.automation.ranch_feed_organic_window_minutes, 60);

    const cfg = normalizeAccountConfig({
        automation: { ranch_feed_normal_goal_stage: 5, ranch_feed_organic_window_minutes: 45, ranch_feed_organic_stage: 'stage_within' },
    });
    assert.equal(cfg.automation.ranch_feed_normal_goal_stage, 5);
    assert.equal(cfg.automation.ranch_feed_organic_window_minutes, 45);
    assert.equal(cfg.automation.ranch_feed_organic_stage, 'stage_within');
});
