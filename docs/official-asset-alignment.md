# 官方资源对齐手册（名称 / 贴图 / 活动作物）

> 适用版本：2026-11 之后的游戏配置结构。游戏每期活动都会加新作物，
> 这份文档解决一件事：**新作物 / 新活动上线后，用最短路径把「名称、贴图、种植链路」补齐，并证明补对了。**

---

## 0. 结论先行

| 资源 | 能不能自动拿 | 怎么拿 |
| --- | --- | --- |
| 配置表（ItemInfo / Plant / EventPlants / Goods…） | **能，全自动** | CDN 下载 `cc.TextAsset` → Base64 → XOR 解密，密钥就在 `tools/download-game-config.js` 里 |
| 贴图（`.png`） | **半自动** | 官方 CDN 的 `native/` 路径 404 有防盗链，只能从手机 `gamecaches` 取 `.astc` 再解码 |
| bundle 版本号 | 不能凭空取 | 嗅探代理 / HAR / 手机缓存 manifest，三选一 |

一句话记住分工：

> **配置跟着 CDN 走，贴图跟着手机走。**

先跑一次体检，知道自己现在缺什么，再决定做哪一步：

```bash
node tools/audit-asset-alignment.js
```

---

## 1. 三条数据通道（按优先级用）

### A. 上游仓库（最快，优先）

本项目部署跟的是 fork `XHF-M/qq-farm-bot`，但**配置和贴图的更新速度看 `muyuewang/qq-farm-bot-404`**，它对官方配置跟得最紧（`EventPlants.json` 就是先从那里拿到的）。

```bash
git fetch muyuewang main
git log --oneline -12 FETCH_HEAD          # 先看有没有配置类提交
git show <sha>:core/src/gameConfig/EventPlants.json > /tmp/ev.json
```

拿到后和新版做 diff，只挑变化的部分合进来，不要整文件覆盖（本 fork 有自有改动）。

### B. CDN 直下 + 解密（上游没跟上时）

`tools/download-game-config.js` 已经内置解密：`decodeConfig()` 对 `cc.TextAsset.text` 先严格 Base64 解码，再用 `XOR_KEY`（`NQF_SHANGXIANDAMAI_#2026_SECURE`）循环异或，得到明文 JSON。

```bash
# 需要两个参数：CDN 根地址 + mainscene 的 bundle 版本号（见第 3 节怎么拿）
node tools/download-game-config.js \
  --cdn-server https://cdn-resource.nqf.qq.com/release/ \
  --bundle-version <mainscene版本号> \
  --output tools/json
```

输出：`tools/json/` 下 7 张主表 + `allconfig/` 下其余全部配置（活动作物常在 allconfig 里）。

> 密钥变了的表现：报「解密结果不是有效 UTF-8 / 不是有效 JSON」。
> 密钥来源是小程序反编译包里的 settings，换版本后需要重新提取，再改 `XOR_KEY` 常量。

### C. 手机缓存（贴图唯一可行路径）

完整细节见 [从手机缓存取游戏资源](asset-from-phone-cache.md)，这里只留主干：

```bash
ADB="C:/Users/Administrator/AppData/Local/Android/Sdk/platform-tools/adb.exe"
# 1. 定位 bundle 缓存（plant = 作物贴图，mainscene = 配置，extraRes = 其他 UI）
"$ADB" shell "ls /sdcard/Android/data/com.tencent.mm/MicroMsg/wxanewfiles/*/gamecaches/"
# 2. 整目录拉下来
"$ADB" pull "/sdcard/.../gamecaches/plant/" .capture/phone/plant
# 3. astc → png
.capture/tools/bin/astcenc-avx2.exe -dl in.astc out.png -silent
```

认图靠 **内容匹配**（拿项目里旧图当锚点做一对一最小代价分配），不要靠文件名或时间戳 —— 缓存文件名是时间戳，实测会错位。

---

## 2. 命名规则（务必背下来，对齐 90% 靠它）

官方资源名是 `Crop_<n>` / `Crop_<n>_Seed`，对应 id 是**加法**，不是字符串拼接（`n` 可以超过三位）：

| 对象 | 公式 | `n=307`（红薯） | `n=6030`（月下美人） |
| --- | --- | --- | --- |
| 作物（植物） | `1020000 + n` | 1020307 | 1026030 |
| 种子 | `20000 + n` | 20307 | 26030 |
| 果实（收获物） | `40000 + n` | 40307 | 46030 |
| 黄金作物（变异 5） | `1120000 + n` | 1120307 | 1126030 |
| 黄金果实 | `1040000 + n` | 1040307 | 1046030 |
| 贴图资源名 | `Crop_<n>` / `Crop_<n>_Seed` | `Crop_307_Seed` | `Crop_6030` |

推论（写代码时的硬约束）：

- `1020000 → 1120000` 偏移 `+100000`；`1020000 → 1040000` 偏移 `+20000`。
- **黄金作物 id 减掉 1020000 再加 1040000 = 黄金果实 id**，体检脚本就是按这个推的。
- 贴图文件名一律 `<id>.png`，同一张图允许落多份（作物 / 种子 / 果实各一份，内容是同一张）。
- 例外：`asset_name` 以 `Plant_` 开头的（如 `Plant_1028004` 比熊棉花糖）是**特殊玩法植物**，官方本身不给 `seed_id`，不会被种出来，不要当缺口补。

---

## 3. 新版本对齐 SOP（照着做）

### Step 1｜先体检，拿到缺口清单

```bash
node tools/audit-asset-alignment.js
```

看到 `error` 才算必须处理（会出现「植物1020307」「物品40307」这种裸 ID）；`warn` 是可能退化；`info` 只影响展示细节。

### Step 2｜同步配置表（三选一）

按第 1 节的 A → B → C 优先级。要合的是这几张：

| 文件 | 什么时候变 |
| --- | --- |
| `ItemInfo.json` | 新道具 / 新货币 / 活动材料（占 99% 的变更） |
| `EventPlants.json` | **每期活动作物**，字段 `id / seed_id / fruit_id / asset_name / name / grow_phases` |
| `Plant.json` | 常驻作物（新增大版本作物时） |
| `MutantEffect.json` / `BuffCfg.json` / `Illustrated.json` | 新变异 / 新图鉴（低频） |

合完再跑一次体检，确认 `[1]` 段里的名称全都有了。

> **判定规则：活动作物一旦出现在官方 `Plant.json` 里，就该迁进主表，并从 `EventPlants.json` 删掉同 id 条目。**
> 官方会把限时作物"转正"成常驻作物（红薯就是例子：`bc7f235c` 之后官方 Plant 表带了完整
> `grow_phases` / `exp` / `land_level_need` / `mutant_effect_plant`）。留在活动表里只能拿到
> 精简字段，`getPlantGrowTime()` 和 `getPlantExp()` 会返回 0。
> 迁的时候 `activity-crops.ts` 的条目**要留着**，`isActivitySeed()` 还靠它做"活动种子优先"排序。

### Step 3｜确认哪些贴图真的缺

体检里 `png:plant / png:seed / png:fruit` 三类。**只有这几类才需要动手机**：

```
缺 png:plant   → 作物图（成熟/生长态）
缺 png:seed    → 种子袋图
缺 png:fruit   → 果实图（背包里那格）
```

种子图和果实图通常是同一张，作物图是另一张。

### Step 4｜拿 bundle 版本号（只有走 CDN 下载才需要）

```bash
# 方式一：自带嗅探代理（手机手动设代理 → 装 CA → 打开游戏）
node tools/sniff-asset-urls.js --port 18000
node tools/check-capture.js --bundle plant      # 直接打印可执行的下载命令

# 方式二：已经导出了 HAR
node tools/har-scan.js farm.har --grep "config\."

# 方式三：手机缓存里的 manifest（.capture/phone/plant/*.json，最大的那个）
```

> Android 7+ 上微信小游戏的资源走原生网络栈，**Fiddler/Charles 只能抓到 CONNECT，内容解不出来**。别在那儿耗时间，直接用方式一或方式三。

### Step 5｜取贴图并落盘

从缓存解码出 PNG 后，按 id 命名放进：

```
core/src/gameConfig/seed_images_named/seed_images/<id>.png
```

判定要不要覆盖旧图（用 48×48 RGBA 平均绝对差做距离）：

| 距离 | 含义 | 动作 |
| --- | --- | --- |
| ≤ 3 | 同一张图（ASTC 有损差异） | 不覆盖，保留无损旧图 |
| 3 ~ 10 | 同一图案的轻微色差 | 不覆盖 |
| > 10 | 美术改版 | 覆盖，但**先拼对比图肉眼核对** |

跨作物的距离通常 > 100，同作物新旧版 15~25，噪声 < 5，分档很干净。

### Step 6｜黄金态（超变）补齐

活动作物的黄金态名称不来自配置，而是 `activity-crops.ts` 的 `goldenPlantId` 补录（原因见第 5 节的已知限制）。若体检 `info` 里出现 `golden-no-item`：

- 名称：在 `activity-crops.ts` 的 `ACTIVITY_CROP_LIST` 补 `goldenPlantId` / `goldenItemId` / `goldenName`；
- 贴图：`104xxxx.png` 可用果实图调金色生成，`112xxxx.png` 用作物图调金色。

### Step 7｜重编 + 重启 + 验图

```bash
# core 改过 TS 必须重编（面板读的是 core/dist）
# 注意 build 里是两个 tsc（主进程 + client），别只跑单个 tsc
pnpm -C core build

# 改过设置页等前端才需要
pnpm -C web build

# 新增 png 必须重启 core —— 图片索引只在 loadConfigs() 时扫一次目录
# 本机：双击 start-local.bat；线上：redeploy
```

验证三件事：

1. 面板首页作物卡片显示中文名 + 正确贴图（不是「植物1020307」+ 绿芽占位）
2. 背包里种子可见、可勾选进自动种植
3. 设置页「优先种植种子」下拉里能看到它

---

## 4. 代码侧：数据流向与改动点

### 4.1 三张表的关系与优先级

```
Plant.json          官方主表，常驻作物
      ↓ 查不到时兜底
EventPlants.json    活动 / 节令作物（每期更新）
      ↓ 还查不到时兜底
activity-crops.ts   手写补录，仅救急（官方配置拿不到时）
```

- `findPlant()` = `plantMap.get(id) || eventPlantMap.get(id)` —— 主表优先，活动表补缺口。
- `loadEventPlants()` 里有一句 `if (plantMap.has(id)) continue;`：**主表里已有的以主表为准**，避免活动表覆盖常驻作物。
- 加载顺序在文件末尾，`loadConfigs()` 必须在两个 register 之前，否则 `itemInfoMap` 还是空的：

```ts
loadConfigs();
registerActivityItems();
registerActivityPlants();
```

### 4.2 为什么活动作物不能并进 `seedToPlant`

`getAllSeeds()` 会拿 `seedToPlant` 生成商店兜底列表、图鉴和培育策略。把限时活动种子并进去，自动种植会把它当成常驻商品，活动结束后天天报「种子不足」。

所以活动作物单独存三张表：`eventPlantMap` / `eventSeedToPlant` / `eventFruitToPlant`，只在主表查不到时兜底。新加逻辑时**不要图省事往 `seedToPlant` 里塞**。

### 4.3 贴图查找链（`getItemImageById`）

按顺序命中，任一步成功就返回：

1. `seed_images/<id>.png` 文件存在 → 直接用
2. `ItemInfo.icon_res` 指向的资源，找**同 icon 的另一个 id** 的图（例如解锁卡复用作物模型）
3. `ItemInfo.asset_name` 同理
4. `activity-crops.ts` 的静态图路径

所以：**只要文件名等于 id，前 3 步都不走**。这是最省事的对齐方式，也是为什么命名规则值得背。

### 4.4 自动种植怎么看待活动种子

| 位置 | 行为 |
| --- | --- |
| `warehouse.getBagSeeds()` | 用 `getPlantBySeedId()` 过滤，查不到直接 `continue`（活动种子曾在这里被吃掉） |
| `planting.sortBagSeedsForPlanting()` | 活动种子排在**显式优先级之后、其他种子之前**（有期限，不种就浪费） |
| `planting.getAvailableSeeds()` | 追加活动种子，标 `activity:true`、`purchasable:false` |
| `Settings.vue` | 仅在 `bag_priority` 策略下展示，文案「红薯（活动·仅背包）」 |

### 4.5 要改代码时动哪里

| 需求 | 文件 |
| --- | --- |
| 配置解析 / 名称 / 贴图路径 | `core/src/config/gameConfig.ts` |
| 活动作物兜底、黄金态补录 | `core/src/config/activity-crops.ts` |
| 背包识别 | `core/src/services/warehouse.ts` |
| 自动种植排序 | `core/src/services/farm/planting.ts` |
| 设置页下拉 | `web/src/views/Settings.vue` |

---

## 5. 红线与已知坑

**红线**

1. 不要给 `Plant_` 系特殊植物补 `seed_id` —— 服务端没有这个种子，补了会让自动种植一直报错。
2. 不要把活动作物写进 `Plant.json` —— 会污染 `getAllSeeds()`（见 4.2）。
3. 不要按 id 猜 CDN 的贴图 URL —— `native/` 全 404，`download-game-images.js` 的设计原则就是"不猜 URL，只走 manifest"。
4. 覆盖官方图之前必须看对比图 —— 缓存文件名是时间戳，配对错会张冠李戴。

**已知坑**

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 换了 png 但页面没变 | 图片索引只在 `loadConfigs()` 扫一次 | 重启 core |
| 面板显示「web build not found」 | `web/dist` 缺失 | `pnpm -C web build` |
| `RANCH_OFFER_CHANGED` / 面板操作报签名不一致 | 只改了提交侧没改报价侧 | 同一套规则解析两处 |
| `curl` 访问 HTTPS 报 schannel 错误 | 本机 curl 走 schannel | 改用 node `fetch` 验证 |
| 抓包全是 CONNECT | Android 7+ 不信任用户 CA | 走手机缓存（第 1 节 C） |

**已知限制（尚未修，值得排期）**

`getMutantDisplayPlantId()` 只查 `plantMap`（主表），活动作物的黄金态靠 `activity-crops.ts` 手工补录。当前 `EventPlants.json` 里有 9 个作物的 `mutant_effect_plant` 指向 `112xxxx`，而 `112xxxx` 在两张表里都不存在 —— 服务端下发黄金态时名称会退化成「植物1120435」。

推荐改法（约 20 行，建议下次动这块时一起做）：

1. `getMutantDisplayPlantId` 增加 `eventPlantMap` 分支：查不到主表时，解析该活动作物的 `mutant_effect_plant` 匹配 `activeIds`；
2. 黄金态名称不查表，直接合成 `黄金·${原作物名}`（与官方口径一致）；
3. 贴图按 4.3 的链走 id，`112xxxx.png` 缺就退回 `104xxxx.png` 调色版。

---

## 6. 当前基线（2026-11-30 实测）

```
ItemInfo 1181 / Plant 325 / EventPlants 33 / PNG 1442
error 4   warn 8   info 35
```

> 红薯与黄金·红薯已并入官方 `Plant.json`（对齐上游 `bc7f235c`），`EventPlants.json` 中的重复条目已删除，
> 所以活动表从 34 条降到 33 条、主表从 323 条升到 325 条。

**error：缺图，会出现裸 ID**

| id | 名称 | 缺什么 |
| --- | --- | --- |
| 1060032 | 金盏花 | 作物图（种子 26032 / 果实 46032 已有） |
| 1020207 | 绣球花 | 作物图 + 种子图 20207 + 果实图 40207 |

**warn：主表作物缺图（多为黄金态，影响小）**

`1020040 牧草`、`1026038 款冬花`、`1026084 山茶花`、`1126038 黄金·款冬花`、`1126084 黄金·山茶花`、`1120307 黄金·红薯`

**info：黄金/超变版待补 20 项** —— 只影响展示，不影响种植。

处置建议：这些 error 都是"官方有、我们没图"，属于下一次开手机缓存的活，不值得单独跑一趟；等下一期活动要拉图时顺便补掉。`1120307 黄金·红薯` 目前会退到 `1040307.png`（黄金果实图）显示，视觉可接受。

---

## 7. 校验手段（补完必须走一遍）

### 7.1 体检脚本

```bash
node tools/audit-asset-alignment.js            # 人读
node tools/audit-asset-alignment.js --json      # 给脚本/CI 用
node tools/audit-asset-alignment.js --strict    # 有 error 就退出码 1
node tools/audit-asset-alignment.js --only event
```

它检查的是**「配置声明的东西」和「磁盘上真实存在的 png」是否对得上**，不检查图片内容对不对 —— 内容得靠肉眼。

### 7.2 已有回归测试

```bash
node core/tests/activity-crop-display.test.js
node core/tests/activity-crop-planting.test.js
```

覆盖：名称不退化、贴图路径非空、活动种子进背包、排序位置。

### 7.3 视觉验收清单

- [ ] 首页作物卡片：中文名 + 正确图（无「植物1020307」）
- [ ] 背包：种子格有图、数量正确
- [ ] 设置 → 自动种植 → 优先种植种子：能看到新作物并按预期排序
- [ ] 收获记录 / 仓库：果实名称与图正常
- [ ] 黄金态（若有）：显示「黄金·XXX」而不是裸 ID

---

## 8. 附：命令速查

```bash
# 体检
node tools/audit-asset-alignment.js

# 上游配置对比
git fetch muyuewang main && git log --oneline -12 FETCH_HEAD

# CDN 拉配置（需版本号）
node tools/download-game-config.js --cdn-server <cdn> --bundle-version <ver> --output tools/json

# 嗅探版本号
node tools/sniff-asset-urls.js --port 18000
node tools/check-capture.js --bundle plant

# HAR 分析
node tools/har-scan.js <file.har> --grep "config\."

# 手机缓存
adb pull "/sdcard/Android/data/com.tencent.mm/MicroMsg/wxanewfiles/<hash>/gamecaches/plant/" .capture/phone/plant
astcenc-avx2.exe -dl in.astc out.png -silent

# 重编 + 重启
pnpm -C core build      # 主进程 + client 两个 tsc
pnpm -C web build       # 仅改前端时
```

**相关文档**

- [从手机缓存取游戏资源](asset-from-phone-cache.md) —— 贴图提取的完整细节
- [工具脚本](tools.md) —— 各下载工具的参数与输出边界
- [Fork 同步与推送](fork-sync.md) —— 上游怎么拉、怎么推
- [本地改动台账](local-changes.md) —— 本次对齐涉及的自有改动
