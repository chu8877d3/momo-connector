# Momo Connector

通过 [MCP](https://modelcontextprotocol.io/) 查询墨墨背单词的今日进度和词表。使用[墨墨开放 API](https://open.maimemo.com/)，只读，非官方项目。

| 工具 | 用途 |
| --- | --- |
| `get_today_progress` | 查看完成数、计划总数、剩余词数和学习时长（毫秒） |
| `get_today_words` | 按新学、复习、完成状态和当天首次反馈筛选词汇 |

## 本地使用

用 [Bun](https://bun.sh/) 安装依赖。开发时使用的版本是 1.4.5。

```sh
git clone https://github.com/chu8877d3/momo-connector.git
cd momo-connector
bun install --frozen-lockfile
```

把 `.env.example` 复制为 `.env.local`，在 `MAIMEMO_API_TOKEN=` 后填入[墨墨个人 Token](https://open.maimemo.com/open/api/v1/tokens/openapi)。不要把 Token 放在启动参数、聊天或 Issue 里。

在支持 stdio 的 MCP 客户端中添加服务。下面两个路径都要改成本机的绝对路径。

```json
{
  "mcpServers": {
    "momo": {
      "command": "bun",
      "args": ["--env-file=/path/to/momo-connector/.env.local", "/path/to/momo-connector/src/stdio.ts"]
    }
  }
}
```

也可以在项目目录运行 `bun run start`。进程会等客户端从标准输入发来请求，不会打开网页。

## 查询范围

`get_today_progress` 传 `{}` 即可。下面的参数用于查询已完成词里，今天第一次选了「忘记」或「模糊」的词。

```json
{
  "firstResponse": ["FORGET", "VAGUE"],
  "limit": 20
}
```

查新学词用 `isNew: true`，复习词用 `isNew: false`。查未完成词用 `finished: false`，此时不能同时筛选首次反馈。

每次最多从墨墨取 1000 条，筛选后默认展示 20 条，`limit` 可设为 1 到 100。`matchedCount` 统计本次取到的匹配项，`truncated` 表示是否因展示上限省略了部分结果。`coverage` 为 `unknown` 时，无法确认当天词表是否已取全。

## 数据和授权

墨墨的学习接口还在公测，需要开启自动同步。当天如果没打开过 App，进度可能不准，词表也可能取不到。`fetchedAt` 是查询时间，无法用它判断上一次同步的时间。

[墨墨官方说明](https://github.com/maimemo/memo-skills/blob/main/memo-api/SKILL.md)标注网页 Token 有效期为 7 天。遇到 `UPSTREAM_AUTH` 时，检查凭证，必要时重新获取并替换，重启本地服务。遇到 `RATE_LIMITED` 请稍后再试。

连接器不保存学习记录。查询结果会进入所用 AI 客户端的会话。停用时移除客户端配置和本地凭证。如需撤销授权，请在墨墨端处理。

## 开发

- `bun run check` 执行类型检查、Biome 和离线测试，不需要墨墨账号。
- `bun run build` 构建 ChatGPT Sites 入口，输出到 `dist/worker.js`。本地 stdio 模式不需要这一步。

仓库不包含现成的托管实例。`src/worker.ts` 依赖 Sites 验证身份并写入请求头，只适合仅本人可见的站点。自行部署时需要在服务端设置 `MAIMEMO_API_TOKEN` 和 `MOMO_OWNER_DIGEST` 两个密钥。后者是登录邮箱去掉首尾空白、转小写后按 UTF-8 计算的 SHA-256 十六进制摘要。不要把这个入口直接放在允许用户自行传入身份头的公网服务上。

[MIT License](LICENSE)
