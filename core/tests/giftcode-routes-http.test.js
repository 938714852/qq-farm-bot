const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');

const express = require('express');
const { mountGiftCodeRoutes } = require('../dist/controllers/admin/giftcode-routes.js');

/**
 * 路由层的真实 HTTP 冒烟：用编译产物 dist 挂载路由，mock provider 模拟
 * 成功 / 业务拒绝 / 结果未知 / IPC 丢字段四种回包，验证批量调度与结果聚类。
 * 与 services/giftcode 的纯函数单测互补，覆盖 authRequired 与 express 接线。
 */

const TOKEN = 'test-token';
const calls = [];
let server;
let base;

function makeCtx() {
    return {
        tokens: new Set([TOKEN]),
        provider: {
            getAccounts: () => ({ accounts: [] }),
            resolveAccountId: x => x,
            redeemGiftCode: async (accountId, code) => {
                calls.push({ accountId, code });
                if (accountId === '2' || accountId === '4') {
                    const error = new Error(
                        'gamepb.giftcode.GiftCodeService.RedeemGiftCode 错误: code=1048002 礼包码无效或不存在',
                    );
                    error.code = 'GIFT_CODE_REJECTED';
                    error.serverCode = 1048002;
                    // 2 号保留 errorMessage（完整 GatewayError）；4 号模拟 worker IPC 丢字段。
                    if (accountId === '2') error.errorMessage = '礼包码无效或不存在';
                    throw error;
                }
                if (accountId === '3') {
                    const error = new Error('未收到兑换结果，可能已兑换成功，请先检查背包或邮件');
                    error.code = 'GIFT_CODE_OUTCOME_UNKNOWN';
                    error.outcomeUnknown = true;
                    throw error;
                }
                return {
                    code,
                    items: [{ id: 20533, count: 2, name: '金魔方种子', image: '' }],
                    message: '兑换成功',
                    bodyBytes: 12,
                    replyHex: '0a0a08a5a0011002',
                };
            },
        },
    };
}

before(async () => {
    const app = express();
    app.use(express.json());
    mountGiftCodeRoutes(app, makeCtx());
    server = await new Promise((resolve) => {
        const instance = app.listen(0, () => resolve(instance));
    });
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
    if (server) server.close();
});

function post(body, { token = TOKEN, accountId } = {}) {
    return fetch(`${base}/api/giftcode/redeem`, {
        method: 'POST',
        headers: {
            'content-type': 'application/json',
            ...(token ? { 'x-admin-token': token } : {}),
            ...(accountId ? { 'x-account-id': accountId } : {}),
        },
        body: JSON.stringify(body),
    });
}

test('未带 admin token 时路由不可访问', async () => {
    const res = await post({ code: 'ABC' }, { token: '' });
    assert.equal(res.status, 401);
});

test('空口令与超量账号在路由层就拒绝', async () => {
    const empty = await post({ code: '   ' });
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error, '请输入口令码');

    const tooMany = await post({ code: 'X', accountIds: Array.from({ length: 21 }, (_, i) => String(i)) });
    assert.equal(tooMany.status, 400);
    assert.match((await tooMany.json()).error, /最多兑换 20/);
});

test('批量兑换串行执行，单号失败不影响其它账号', async () => {
    calls.length = 0;
    const res = await post({ code: '  FARM2026  ', accountIds: ['1', '2', '3', '4'] });
    assert.equal(res.status, 200);
    const json = await res.json();

    assert.equal(json.ok, true);
    assert.equal(json.data.code, 'FARM2026', '口令在路由层 trim');
    assert.equal(json.data.total, 4);
    assert.equal(json.data.successCount, 1);
    assert.equal(json.data.failedCount, 3);
    assert.equal(json.data.unknownCount, 1);
    assert.match(json.message, /其中 1 个结果未知/);

    assert.deepEqual(calls.map(c => c.accountId), ['1', '2', '3', '4'], '按传入顺序串行');
    assert.ok(calls.every(c => c.code === 'FARM2026'), '传给 provider 的是 trim 后的口令');

    assert.equal(json.data.results[0].ok, true);
    assert.equal(json.data.results[0].items[0].name, '金魔方种子');
    assert.equal(json.data.results[0].replyHex, '0a0a08a5a0011002');
    assert.equal(json.data.results[1].ok, false);
    assert.equal(json.data.results[1].serverCode, 1048002);
    assert.equal(json.data.results[1].message, '礼包码无效或不存在');
    assert.equal(json.data.results[2].outcomeUnknown, true);
    // IPC 丢了 errorMessage 时，仍要从拼装的 Error.message 里剥掉英文前缀。
    assert.equal(json.data.results[3].message, '礼包码无效或不存在');
});

test('不传 accountIds 时沿用 x-account-id', async () => {
    const res = await post({ code: 'ONE' }, { accountId: '9' });
    const json = await res.json();
    assert.equal(json.data.total, 1);
    assert.equal(json.data.results[0].accountId, '9');
});
