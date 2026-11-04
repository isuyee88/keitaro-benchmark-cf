# M6.5 PA-10 用户任务验收记录

- 运行时间：2026-11-04T16:33:14.373Z
- 命令：`node ops/scripts/dev/user-tasks.mjs`
- 结果：10/10 通过
- 性质：脚本化模拟用户主路径（Playwright），接口使用固定 fixture / 内存桩；
  证明 UI 流程可复跑，不替代真实用户手工走查与云端真实数据验收。
- 阻断判定：任务断言失败、控制台 error、被 401 踢回登录页，任一出现即失败。

| # | 任务 | 结果 | 用时 |
|---|---|---|---|
| 任务 01 | 登录并进入 Dashboard | PASS | 3139 ms |
| 任务 02 | 新建 Offer 并出现在列表 | PASS | 3369 ms |
| 任务 03 | 编辑 Offer 名称并保存 | PASS | 2754 ms |
| 任务 04 | 删除 Offer 后从列表消失 | PASS | 2013 ms |
| 任务 05 | 在 Campaign 列表按名称搜索 | PASS | 1847 ms |
| 任务 06 | 新建 Campaign 并设置默认 Offer | PASS | 2251 ms |
| 任务 07 | 新建 Flow 并关联 Campaign | PASS | 1928 ms |
| 任务 08 | 创建报表并导出 CSV | PASS | 1622 ms |
| 任务 09 | 修改 Main Settings 并保存 | PASS | 1441 ms |
| 任务 10 | 从 Archive 恢复已删除对象 | PASS | 1319 ms |

## 逐任务步骤与卡点

### 任务 01 · 登录并进入 Dashboard

1. 打开登录页
2. 输入凭据并登录
3. 落到 Dashboard

- 结果：PASS（3139 ms）
- 卡点：无

### 任务 02 · 新建 Offer 并出现在列表

1. 进入 Offers 并新建
2. 填写名称与 URL
3. 回列表可见

- 结果：PASS（3369 ms）
- 卡点：无

### 任务 03 · 编辑 Offer 名称并保存

1. 打开 Offer 详情
2. 改名并保存
3. 列表显示新名称

- 结果：PASS（2754 ms）
- 卡点：无

### 任务 04 · 删除 Offer 后从列表消失

1. 打开 Offer 详情
2. 确认删除（归档语义）
3. 列表不再出现

- 结果：PASS（2013 ms）
- 卡点：无

### 任务 05 · 在 Campaign 列表按名称搜索

1. 打开 Campaigns
2. 输入搜索词
3. 只剩匹配行

- 结果：PASS（1847 ms）
- 卡点：无

### 任务 06 · 新建 Campaign 并设置默认 Offer

1. 进入 Campaigns 并新建
2. 填写名称与默认 Offer
3. 列表可见并回读默认 Offer

- 结果：PASS（2251 ms）
- 卡点：无

### 任务 07 · 新建 Flow 并关联 Campaign

1. 进入 Flows 并新建
2. 填写名称与 Campaign ID
3. 列表可见新 Flow

- 结果：PASS（1928 ms）
- 卡点：无

### 任务 08 · 创建报表并导出 CSV

1. 选择分组维度
2. 报表出现数据
3. 导出 CSV

- 结果：PASS（1622 ms）
- 卡点：无

### 任务 09 · 修改 Main Settings 并保存

1. 打开 Main settings
2. 修改落地页路径并保存
3. 显示已保存

- 结果：PASS（1441 ms）
- 卡点：无

### 任务 10 · 从 Archive 恢复已删除对象

1. 打开 Archive 的 Offers 页签
2. 恢复该对象
3. 空态提示出现

- 结果：PASS（1319 ms）
- 卡点：无

## 备注

- Playwright 退出码：0
- 卡点修复后重跑本脚本即可更新本文件。
