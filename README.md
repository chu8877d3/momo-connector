# Momo Connector

Momo Connector 是一个单用户的非官方 [MCP](https://modelcontextprotocol.io/) 服务。通过[墨墨开放 API](https://open.maimemo.com/) 查询学习进度、词表、复习安排和个人笔记。默认只读。需要[收集生词](#收集生词)时，可以单独开启预览，在浏览器里逐次确认写入。

| 接入方式 | 启动方式 | 学习历史 |
| --- | --- | --- |
| 本机 stdio | MCP 客户端启动子进程 | 默认关闭，指定 SQLite 文件后启用 |
| 独立 HTTP | `bun run serve` 或 Docker Compose | 默认使用 SQLite，可选定时采集 |
| ChatGPT Sites | 在自己的私有站点发布 | 可选 D1 和站点定时任务 |

三个入口共用下列 10 个工具。启用历史后还可以使用[另外 4 个工具](#学习历史)。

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
| `get_practice_candidates` | 为造句、短文或小测挑一组词，附上每个词的入选依据 |

## 安装和配置

用 [Bun](https://bun.sh/) 安装依赖。开发时使用的版本是 1.4.5。

```sh
git clone https://github.com/chu8877d3/momo-connector.git
cd momo-connector
bun install --frozen-lockfile
```

把 `.env.example` 复制为 `.env.local`，在 `MAIMEMO_API_TOKEN=` 后填入[墨墨个人 Token](https://open.maimemo.com/open/api/v1/tokens/openapi)。不要把 Token 放在启动参数、聊天或 Issue 里。

## 独立 HTTP 服务

```sh
bun run serve
```

在支持 [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) 和自定义请求头的 MCP 客户端里填入以下配置。

| 项目 | 值 |
| --- | --- |
| 服务地址 | `http://127.0.0.1:8787/mcp` |
| 请求头 | `Authorization: Bearer <连接器访问密钥>` |

首次在本机启动时，连接器会把随机密钥写入 `.local/mcp.key`。下次启动沿用这把密钥。只把连接器密钥交给客户端，墨墨 Token 留在服务端。客户端如果只接受 OAuth 登录，目前不能直接接入这个 HTTP 入口。

下面的设置放在 `.env.local` 或服务进程的环境变量里，修改后重启。

| 配置项 | 用法 |
| --- | --- |
| `MOMO_HTTP_TOKEN` | 显式指定连接器密钥，优先于本机密钥文件。Docker 和反向代理部署必填 |
| `MOMO_ADMIN_TOKEN` | 另设一把密钥才会开启 `/history`。浏览器登录用户名为 `momo`，密码为这把管理密钥 |
| `MOMO_NOTEPAD_WRITES` | 填 `1` 开启生词预览。独立 HTTP 服务还需要 SQLite 和管理密钥 |
| `MOMO_DB_PATH` | HTTP 默认写入 `.local/momo.sqlite`。填 `off` 关闭历史，同时取消管理密钥和定时配置。多个入口共用文件时建议填写绝对路径 |
| `MOMO_CAPTURE_AT` | 默认不采集。填 `23:30` 表示每天北京时间 23:30 采集。仅独立 HTTP 进程运行定时任务 |
| `MOMO_HOST`、`MOMO_PORT` | 默认 `127.0.0.1` 和 `8787`。容器内可监听 `0.0.0.0` |
| `MOMO_PUBLIC_ORIGIN` | 使用 HTTPS 反向代理时填外部来源，如 `https://momo.example.org`，不带路径和结尾斜线。客户端地址另加 `/mcp` |

自行设置密钥时，建议用密码管理器分别生成 64 位随机十六进制字符串。不要复用密钥。服务校验 Host 和请求中的 Origin，本机请用 `127.0.0.1`。远程连接时让 HTTPS 代理保留外部 Host 和 Authorization，后端端口只对代理开放。不要把明文 HTTP 端口暴露到公网。

`GET /healthz` 只检查进程能否响应。首次连接后可以列出工具并调用 `get_today_progress`，确认墨墨授权可用。

## Docker Compose

复制 `.env.example` 为 `.env.local`，填好 `MAIMEMO_API_TOKEN` 和 `MOMO_HTTP_TOKEN`。已有配置只需补充缺少的项。

```sh
docker compose up -d --build
docker compose ps
```

[Compose 配置](compose.yaml)只把端口映射到宿主机的 `127.0.0.1:8787`，数据库保存在命名卷的 `/data/momo.sqlite`。容器内的监听地址、端口和数据库路径由 Compose 指定。用 `docker compose down` 停止服务，保留数据卷。更换密钥后运行 `docker compose up -d --force-recreate`。

## 本机 stdio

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

## 英语练习选词

`get_practice_candidates` 默认从今天首次忘记或模糊的词里挑 6 个。想把这些词和熟悉的词搭配起来练习，可以这样传参。

```json
{
  "sources": ["today", "familiar"],
  "excludeSpellings": ["bank", "river"],
  "limit": 6
}
```

按 `sources` 的顺序轮流取词。某一组没词了就继续从其他组挑。拼写去重和排除都忽略大小写。每次最多返回 20 个词，可排除 100 个已练过的词。连接器不保存练习清单，换一组时由客户端传入要跳过的拼写。

| 来源 | 选词依据 |
| --- | --- |
| `today` | 已完成，今天首次反馈是忘记或模糊 |
| `recurring` | 近七天有至少两天首次忘记或模糊，需启用学习历史 |
| `sticking` | 有墨墨的顽固标签 |
| `familiar` | 有学习次数，优先选有熟知标签的词，其次看最近一次熟悉或熟知反馈。最近忘记、模糊或取消熟知的词会跳过 |
| `notepad` | 同时传 `notepadId`，只用词本里的正式词。收进词本不代表已经学过 |

结果会标明来源。最近一次答对和长期掌握有区别，可以先让 AI 用这些词出题，答完再看讲解。某个来源读取失败时会返回错误。来源覆盖不全时，即使没挑到词，也可能还有其他符合条件的词。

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

查询结果会进入所用 AI 客户端的会话，个人笔记和词本内容也一样。停用时移除客户端配置和本地凭证，托管实例还要移除站点密钥。如需撤销授权，请在墨墨端处理。

## 收集生词

开启后会多一个工具 `preview_notepad_words`。可以让 AI 从文章或对话里挑出想记的词，每次传 1 到 50 个英文单词或短语。新建词本填标题，追加到已有词本填 `list_notepads` 返回的编号。两种用法如下。

```json
{"title":"阅读生词","words":["river","River","look up"]}
```

```json
{"notepadId":"example_id","words":["river","planet"]}
```

预览会列出新增的词、词本里已有的词和这次重复的词。查重忽略大小写和多余空格。没有新增时不会生成确认链接。新建会检查同名词本，已有 100 本及以上时暂不支持新建。

打开返回的链接，核对目标和词条，再确认写入。也可以在 `/collect` 取消预览。预览 10 分钟内有效，确认或取消后清除候选词，过期记录在下次访问预览或采集时清理。聊天里回复“确认”不会写入。

只支持新建未发布词本，或追加到未发布的普通词本。章节模式追加到最后一章，文本模式追加到末尾。墨墨更新时需要提交全文。确认时会重读词本，发现内容或标签等有变化就停止。**写入期间请别同时编辑这本词本。** 如果回读结果对不上或网络超时，请先去墨墨核对，连接器不会自动重试。

- 独立 HTTP 和 Docker 开启后，浏览器用管理密钥登录。不要把这把密钥交给 MCP 客户端。
- stdio 需要同时运行独立 HTTP 服务。两个进程都开启预览，使用相同的墨墨凭证、SQLite 文件绝对路径和管理页地址。管理密钥只配在 HTTP 服务里。
- Sites 需要绑定 D1，应用[预览表迁移](drizzle/0001_notepad_previews.sql)，在服务端设置 `MOMO_NOTEPAD_WRITES=1` 并私有发布。确认页只接受本人登录。

真实账号已验证预览。新建和追加目前只用模拟数据测过。

## 学习历史

独立服务和 stdio 使用 SQLite。Sites 可以绑定 D1 数据库 `DB`，部署时一并应用[建表文件](drizzle/0000_daily_snapshots.sql)。历史只保存在各自配置的数据库里，不会在不同部署间自动同步。

| 工具 | 用途 |
| --- | --- |
| `capture_study_snapshot` | 记录今天的学习进度和时长、已完成复习词数、首次忘记或模糊的词、明天预计复习的词数。同一天再次保存会更新原记录 |
| `get_study_history` | 默认汇总近 7 天。查近 30 天用 `{"days":30}`，也可以用 `endDate` 指定结束日期 |
| `get_recurring_weak_words` | 按不同日期统计首次忘记或模糊的词。默认至少出现两天，可以用 `minDays` 调整 |
| `get_study_brief` | 一次查看今天的实时进度、近七天的学习变化、重复遗忘词数和未来七天的复习安排 |

给 `get_study_brief` 传 `{}`。近七天包含今天，汇总只计已保存的快照，别把今天的实时进度再加一次。采集不足两天时，`recurringCount` 为 `null`。如果某一项暂时查不到，`issues` 会说明原因，其他成功的结果会保留。

采集日按北京时间算。快照只反映采集时墨墨已经同步的数据。没有采集的日期会单独列出，无法补回之前的记录。复习对照用的是前一天的预估数和当天实际完成的复习词数，差值可能来自计划变化、未完成或词表缺失。

保留范围为今天及之前 89 天。每次采集会清理更早的快照，定时任务停跑时，过期数据不再显示，等下次采集再清理。站点的「学习历史」页可以手动保存、导出 JSON 或清除全部快照。导出文件含个人词汇，请妥善保管。

独立服务到点后会保存并回读。当天启动晚了，会先检查有没有到点后保存的记录，缺少时补采一次。每个数据库只运行一个定时进程。Sites 的任务单独配置，停用时先暂停任务，再清除历史，避免下次采集重新写入。

### 迁移历史

在原站点的 `/history` 导出 JSON，放入新服务的 `.local/` 目录。用下面的命令把记录导入当前 SQLite 库，也可以导出一份新文件核对。命令使用 `MOMO_DB_PATH`，留空时和独立 HTTP 服务共用默认路径。

```sh
bun run history:import .local/momo-history.json
bun run history:export .local/momo-history-check.json
```

只接受版本 1、时区为 `Asia/Shanghai` 的快照文件。同一天保留采集时间较晚的记录，超出 90 天的记录跳过。文件格式不符或含未来时间时整批拒绝。导出不会覆盖已有文件。迁移不会清除原站点数据，也不会切换定时任务。

使用 Docker 时，把文件复制到容器再执行导入。导出时反向复制，注意保护包含词汇的文件。

```sh
docker compose cp .local/momo-history.json momo:/tmp/momo-history.json
docker compose exec -T momo bun run history:import /tmp/momo-history.json
docker compose exec -T momo bun run history:export /tmp/momo-history-check.json
docker compose cp momo:/tmp/momo-history-check.json .local/momo-history-check.json
```

## 自己部署到 ChatGPT Sites

1. 创建仅本人可见的 Worker 站点，开启 MCP。先用虚构数据确认匿名用户和非本人无法调用工具。保留平台生成的项目 ID，不要提交站点配置、密钥或真实学习记录。
2. 运行 `bun run build`。将 `dist/worker.js` 作为站点的 `dist/server/index.js`，保留站点自己的 `dist/.openai/hosting.json`。需要历史时，在清单里配置 `"d1": "DB"`，把迁移文件放在 `dist/drizzle/`。更新已有站点时保留原数据库绑定。
3. 在服务端配置下文的两个密钥，私有发布后连接站点插件。先查今日进度，再对照已同步的墨墨 App。历史功能需另测保存和回读。未绑定数据库时有 10 个工具，绑定后有 14 个，再开启生词预览共 15 个。
4. 定时任务使用本人已连接的插件。保存后调用 `get_study_history`，传 `{"days":1}`，检查当天的采集时间是否早于保存回执。若时间更早，检查当次任务是否真正写入。通知中只需保留成功或失败及错误码。

**排查采集问题**

- 工具列表没更新时，先在新会话里重新选择插件。站点发布和客户端刷新可能有时间差。
- 先在 `/history` 确认最近采集时间，再看定时任务的运行记录。首次采集之前的空白日期无需补采。当天漏采可以在同步后手动保存。
- 采集时如果连接中断或收到 502、503，失败的读取最多再试一次。`CAPTURE_CHANGED` 表示采集跨日或进度对不上，请同步后重新采集。`HISTORY_UNAVAILABLE` 请检查数据库绑定和迁移。别把失败当成当天没有学习。

## 开发

- `bun run check` 执行类型检查、Biome 和离线测试，不需要墨墨账号。
- `bun run build` 构建 ChatGPT Sites 入口，输出到 `dist/worker.js`。本地 stdio 模式不需要这一步。

`src/worker.ts` 只供 Sites 入口使用，依赖平台验证身份并写入请求头。Sites 需要在服务端设置 `MAIMEMO_API_TOKEN` 和 `MOMO_OWNER_DIGEST` 两个密钥。后者是登录邮箱去掉首尾空白、转小写后按 UTF-8 计算的 SHA-256 十六进制摘要。独立部署请使用 `bun run serve`，不要直接把 Worker 放到公网。

[MIT License](LICENSE)
