// #85：lint-staged 命令行分批——v17 对单批 >~200 个 staged 文件拼单条命令，
// 撞 Windows cmd 8191 字符上限（CI-1 首格实测，见 ops/runbook/cicd.md §4）。
// 配置从 package.json 迁到这里改用函数式任务，按每批 ~80 文件返回**任务数组**：
// lint-staged 对数组逐项独立执行（不经 shell 串接），杜绝 `A && B` 被 string-argv
// 整条吞成首命令参数的坑（eslint 会收到 '--write' 报 Invalid option）。
const BATCH = 80;

/** 把文件列表按 BATCH 切片，每片生成一条任务命令；空输入返回空数组跳过。 */
function chunked(files, build) {
  const tasks = [];
  for (let i = 0; i < files.length; i += BATCH) {
    tasks.push(build(files.slice(i, i + BATCH)));
  }
  return tasks;
}

const q = (files) => files.map((f) => `"${f}"`).join(" ");

export default {
  "*.{ts,tsx}": (files) => [
    ...chunked(files, (batch) => `eslint --fix ${q(batch)}`),
    // prettier 不按批切（单条命令对 200 文件也远低于 8191）。
    ...chunked(files, (batch) => `prettier --write ${q(batch)}`),
  ],
  "*.{mjs,js,cjs,json}": (files) => chunked(files, (batch) => `prettier --write ${q(batch)}`),
};
