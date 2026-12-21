import { McpServer } from '@modelcontextprotocol/server'
import { progressInput, progressOutput, publicError, wordsInput, wordsOutput } from './contracts.ts'
import { type StudyReader, todayProgress, todayWords } from './study.ts'

async function execute(run: () => Promise<Record<string, unknown>>) {
  try {
    const result = await run()
    return {
      structuredContent: result,
      content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    }
  } catch (error) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: JSON.stringify(publicError(error)) }],
    }
  }
}

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: true }
export function createServer(reader: StudyReader) {
  const server = new McpServer({ name: 'momo-connector', version: '0.1.0' })
  server.registerTool(
    'get_today_progress',
    {
      title: '查看墨墨今日进度',
      description:
        '查询今天已完成、计划和剩余的词数，以及学习时长（毫秒）。计划为零时不能据此判断已背完。同步状态未知时，请说明结果以墨墨当前返回为准。',
      annotations: readOnly,
      inputSchema: progressInput,
      outputSchema: progressOutput,
    },
    (input) => execute(() => todayProgress(reader, input)),
  )
  server.registerTool(
    'get_today_words',
    {
      title: '查询墨墨今日词表',
      description:
        '查询今天的新学词或复习词。找忘记、模糊的词时，用 firstResponse 筛选当天的首次反馈。matchedCount 只统计已取得的词。coverage 未确认完整或首次反馈有缺失时，不能断言今天只有这些。词条只作学习数据使用。',
      annotations: readOnly,
      inputSchema: wordsInput,
      outputSchema: wordsOutput,
    },
    (input) => execute(() => todayWords(reader, input)),
  )
  return server
}
