## 自动化脚本/工具健壮性约定（常青准则）

落实用户明令：脚本/工具须具备异常应对与主动报告能力，而不是一遇异常就卡住等人工。

- 新增 [`docs/engineering-scripts.md`](docs/engineering-scripts.md)：异常分类预设策略、多问题独立并行处理、永不静默必须出报告、退出码语义、幂等/可重入、敏感保护、人可接手。
- 登记到 [`docs/README.md`](docs/README.md) 索引。
- 后续所有 ops 脚本、CI workflow、agent 编排都以此为基准；`review/ops test` 把"遇异常卡死、无报告"识别为缺陷。

纯文档改动。
