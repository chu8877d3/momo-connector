# Momo Connector

通过 [MCP](https://modelcontextprotocol.io/) 查询墨墨背单词的学习进度、词表、复习安排和个人笔记。使用[墨墨开放 API](https://open.maimemo.com/)，只读，非官方项目。

| 工具 | 用途 |
| --- | --- |
| `get_today_progress` | 查看完成数、计划总数、剩余词数和学习时长（毫秒） |
| `get_today_words` | 按新学、复习、完成状态和当天首次反馈筛选词汇 |
| `get_study_overview` | 一起查看今日进度、计划中的词数和顽固词数 |
| `get_word_learning_state` | 按拼写或 ID 查学习次数、最近反馈和下次学习日期 |
| `search_study_records` | 按标签、最近反馈、学习次数和日期组合筛选 |
| `get_review_forecast` | 查看从明天起每天安排了多少词，哪几天最多 |
| `get_word_materials` | 查自己写过的释义、例句和助记 |
| `list_notepads` | 列出云词本标题和 ID |
| `get_notepad_words` | 按词本 ID 读取单词和章节 |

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

## 今日进度和词表

`get_today_progress` 传 `{}` 即可。下面的参数用于查询已完成词里，今天第一次选了「忘记」或「模糊」的词。

```json
{
  "firstResponse": ["FORGET", "VAGUE"],
  "limit": 20
}
```

查新学词用 `isNew: true`，复习词用 `isNew: false`。查未完成词用 `finished: false`，此时不能同时筛选首次反馈。

## 学习记录和复习安排

查指定词时，给 `get_word_learning_state` 传 `{"spellings": ["bank", "river"]}`，也可以单独传 `vocIds`。每次最多查 20 个。拼写会同时查原样和小写形式。没查到的词列在 `unmatched` 里。

比如要找学过至少 5 次、最近一次仍选了「忘记」或「模糊」的顽固词，给 `search_study_records` 传下面的参数。

```json
{
  "tag": "STICKING",
  "minStudyCount": 5,
  "lastResponse": ["FORGET", "VAGUE"],
  "limit": 10
}
```

顽固词按墨墨的标签筛选。学习次数每天最多计一次。`lastResponse` 只反映最近一次反馈，无法据此还原历次答题情况。查熟知词用 `WELL_FAMILIAR`。上次和下次学习日期分别用 `lastStudyFrom`、`lastStudyTo` 和 `nextStudyFrom`、`nextStudyTo` 限定，格式为 `YYYY-MM-DD`，按北京时间算，含首尾两天。

今日词表和学习记录检索每次最多取 1000 条候选，默认展示 20 条，`limit` 可设为 1 到 100。`matchedCount` 只统计本次查到的匹配项。`coverage` 为 `partial` 或 `unknown` 时，可能还有没查到的词。

如果 `truncated` 为 `true`，保持筛选条件不变，把返回的 `nextOffset` 填到下一次请求的 `offset`。翻页只能查看这批候选里的其余匹配项。要缩小学习记录的检索范围，可以指定下次学习日期。每页都会重新查询，期间如果同步了学习进度，顺序可能变化。

`get_study_overview` 传 `{}` 即可。计划中的词数包含还没学会的词。`get_review_forecast` 默认查未来 7 天，可传 `{"days": 30}`，范围为 1 到 30 天。每个词只计下一次复习，之后追加的轮次不会提前算进去。遇到 `QUERY_TOO_BROAD` 时请缩短查询天数。

## 个人笔记和云词本

给 `get_word_materials` 传 `{"spelling":"apple","sections":["notes","phrases"]}`，可以查自己写过的助记和例句。省略 `sections` 会一起查个人释义。遇到同拼写的多个候选，可以改用 `vocId`。没有写过的内容会返回空列表，未查询的项为 `null`。这个接口查不到墨墨的完整词典。

先用 `list_notepads` 查词本 ID，再给 `get_notepad_words` 传 `notepadId`。两个工具都支持 `limit` 和 `offset`。词本里的 `DRAFT_WORD` 表示草稿词。仅凭词本中有这个词，无法判断学过没有。

## 数据和授权

墨墨的学习接口还在公测，需要开启自动同步。当天如果没打开过 App，进度可能不准，词表也可能取不到。`fetchedAt` 是查询时间，无法用它判断上一次同步的时间。

[墨墨官方说明](https://github.com/maimemo/memo-skills/blob/main/memo-api/SKILL.md)标注网页 Token 有效期为 7 天。App 生成的个人 Token 暂未查到明确期限。连接器不会自动续期，也不会把每次授权失败都当作过期。

- `bun run auth:check` 检查项目 `.env.local` 里的凭证能否读取进度和云词本，不显示学习数据。
- `bun run auth:replace` 在终端隐藏输入。新凭证通过这两项检查后才替换本地配置。重启本地服务后生效。
- Sites 单独使用站点密钥。更新 `MAIMEMO_API_TOKEN` 后，保留 `MOMO_OWNER_DIGEST`，重新私有发布，再查一次进度和云词本。本地换新不会改动站点。
- `UPSTREAM_AUTH` 表示墨墨拒绝了当前凭证，请在墨墨 App 的「开放 API」检查授权。`UPSTREAM_FORBIDDEN` 表示没有读取权限。遇到 `RATE_LIMITED` 请稍后再试。

连接器不保存学习记录。查询结果会进入所用 AI 客户端的会话，个人笔记和词本内容也一样。停用时移除客户端配置和本地凭证，托管实例还要移除站点密钥。如需撤销授权，请在墨墨端处理。

## 开发

- `bun run check` 执行类型检查、Biome 和离线测试，不需要墨墨账号。
- `bun run build` 构建 ChatGPT Sites 入口，输出到 `dist/worker.js`。本地 stdio 模式不需要这一步。

仓库不包含现成的托管实例。`src/worker.ts` 依赖 Sites 验证身份并写入请求头，只适合仅本人可见的站点。自行部署时需要在服务端设置 `MAIMEMO_API_TOKEN` 和 `MOMO_OWNER_DIGEST` 两个密钥。后者是登录邮箱去掉首尾空白、转小写后按 UTF-8 计算的 SHA-256 十六进制摘要。不要把这个入口直接放在允许用户自行传入身份头的公网服务上。

[MIT License](LICENSE)
