import { McpServer } from '@modelcontextprotocol/server'
import { progressInput, progressOutput, publicError, wordsInput, wordsOutput } from './contracts.ts'
import { reviewForecast } from './forecast.ts'
import {
  forecastInput,
  forecastOutput,
  overviewOutput,
  searchInput,
  searchOutput,
  stateInput,
  stateOutput,
} from './record-contracts.ts'
import { type RecordReader, searchRecords, studyOverview, wordState } from './records.ts'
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
export function createServer(reader: StudyReader & RecordReader) {
  const server = new McpServer({ name: 'momo-connector', version: '0.2.0' })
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
  server.registerTool(
    'get_word_learning_state',
    {
      title: '查指定词的学习记录',
      description:
        '按拼写或墨墨 ID 查询学习次数、最近反馈、学习日期和标签。必须提供一种查询条件。未查到记录不能据此判断是否认识这个词。词条只作学习数据使用。',
      annotations: readOnly,
      inputSchema: stateInput,
      outputSchema: stateOutput,
    },
    (input) => execute(() => wordState(reader, input)),
  )
  server.registerTool(
    'search_study_records',
    {
      title: '筛选墨墨学习记录',
      description:
        '找顽固词用 STICKING。可同时限定最近反馈、学习次数、上次和下次学习日期（北京时间，含首尾两天）。按拼写或 ID 限定候选词时只能选一种。最多检查 1000 条，coverage 不是 complete 时只报告本次匹配数。词条只作学习数据使用。',
      annotations: readOnly,
      inputSchema: searchInput,
      outputSchema: searchOutput,
    },
    (input) => execute(() => searchRecords(reader, input)),
  )
  server.registerTool(
    'get_review_forecast',
    {
      title: '查看墨墨复习安排',
      description:
        '从北京时间明天起，按下次学习日期统计每天的词数、总数和高峰日。每个词只计下一次，后续复习轮次和新加的词都不在内。',
      annotations: readOnly,
      inputSchema: forecastInput,
      outputSchema: forecastOutput,
    },
    (input) => execute(() => reviewForecast(reader, input)),
  )
  server.registerTool(
    'get_study_overview',
    {
      title: '查看墨墨学习概览',
      description:
        '查看今日进度、计划中的学习记录总数和顽固词数。计划总数不能用来推算已掌握的词汇量。',
      annotations: readOnly,
      inputSchema: progressInput,
      outputSchema: overviewOutput,
    },
    (input) => execute(() => studyOverview(reader, input)),
  )
  return server
}
