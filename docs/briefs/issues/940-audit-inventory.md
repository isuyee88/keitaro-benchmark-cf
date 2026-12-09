# #940/#881/#874 差距盘点（2026-12-08 · 先测量，Robust baseline）

> 开工前先量化现状，避免“全仓重做”。数据来自本机 git 统计（HEAD=50545e20）。

## 一、选择器契约（#940）
| 指标 | 数值 | 判读 |
|---|---|---|
| web/src data-testid= | 457 处 / 87 文件 | 已很标准化，是可靠锚点 |
| e2e getByRole( | 1869 | 角色语义选择器，健壮性好 |
| e2e getByLabel( | 783 | 标签语义，健壮 |
| e2e locator( | 372 | 需抽查是否混用脆弱路径 |
| e2e getByText( | 78 | 文本锚最脆，逐个复核必要时换 testid |
| e2e .click() | 1389 | 多数应链在 role/testid 上，按需抽验断链 |

结论：#940 不是“引入契约”而是“收尾一致性”：把 e2e 里的 getByText/脆弱 locator 迁移到既有 data-testid/role，形成“唯一锚”规范（可加 eslint 规则禁 getByText 用于核心流转）。

## 二、Mantine 规范（#874）
- 使用面：Modal 23、Button 30、ActionIcon 12、Combobox 12（Mantine9 正确用法已在用）、Select 10、Tooltip 4、Popover 3、Pagination 2、Table 3、TextInput 2；Menu/MultiSelect/Tabs=0。
- 自定义 .css/.less = 0：样式未发散，走 Mantine 主题体系。
- 结论：#874 聚焦“还想用但 API 过时”的少数组件（Select→Combobox 迁齐等）与 TS 类型对齐，而非大迁移。

## 三、对标（#881）小面清单（建议切片，每片独立 PR/验收）
1. 边缘首屏/窄屏断点核对（375/1280/1440 无溢出卡壳）——用现有 e2e 矩阵加 2 个尺寸断言；
2. 状态色一致性（成功/警告/危险/中性仅走主题 token，禁内联色）；
3. 表格骨架屏/空态/加载态统一（复用 TcDataTable 基元）；
4. 数字换算/单位（ms/千分位转换）统一展示原子。

## 四、验证方式（Q4）
- 选择器迁移：eslint 规则 + e2e 全绿 + “改选择器即红”负向；
- 视觉：keitaro-shots 对照 + Lighthouse/布局指标不回退；
- Mantine：typecheck + 官方组件 API 用法一致性。