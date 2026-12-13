import { Exam } from '@/types/exam'

const PREFERRED_GENERATORS = [
  'Claude Opus 4.5',
  'Gemini 3 Pro',
  'GPT-5.2 Thinking',
] as const

function isOfficialExam(exam: Exam): boolean {
  return !exam.generatedBy || exam.generatedBy === 'Official'
}

function countSubTasks(exam: Exam): number {
  return exam.questions.reduce((sum, q) => sum + (q.subTasks?.length ?? 0), 0)
}

function getGeneratorRank(generatedBy?: string): number {
  if (!generatedBy) return PREFERRED_GENERATORS.length
  const idx = PREFERRED_GENERATORS.indexOf(
    generatedBy as (typeof PREFERRED_GENERATORS)[number]
  )
  return idx === -1 ? PREFERRED_GENERATORS.length : idx
}

/**
 * Selects a single canonical trainer exam for a (subject, year) group so users
 * are not asked to choose between internal AI-digitization variants.
 */
export function selectPrimaryExam(variants: Exam[]): Exam | null {
  const valid = variants.filter((exam) => exam.questions.length > 0)
  if (valid.length === 0) return null

  const official = valid.filter(isOfficialExam)
  if (official.length > 0) {
    return [...official].sort(
      (a, b) =>
        b.questions.length - a.questions.length ||
        countSubTasks(b) - countSubTasks(a) ||
        a.id.localeCompare(b.id)
    )[0]
  }

  const maxQuestions = Math.max(...valid.map((exam) => exam.questions.length))
  const minCompleteQuestions = Math.ceil(maxQuestions * 0.5)
  const complete = valid.filter((exam) => exam.questions.length >= minCompleteQuestions)
  const candidates = complete.length > 0 ? complete : valid

  return [...candidates].sort(
    (a, b) =>
      getGeneratorRank(a.generatedBy) - getGeneratorRank(b.generatedBy) ||
      countSubTasks(b) - countSubTasks(a) ||
      b.questions.length - a.questions.length ||
      a.id.localeCompare(b.id)
  )[0]
}
