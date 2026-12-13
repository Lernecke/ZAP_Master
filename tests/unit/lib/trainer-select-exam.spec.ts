import { test, expect } from '@playwright/test'
import { selectPrimaryExam } from '@/lib/trainer/select-exam'
import type { Exam, Question } from '@/types/exam'

function makeQuestions(count: number, subTasksPerQuestion = 1): Question[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `q-${i + 1}`,
    number: i + 1,
    type: 'input',
    prompt: `Frage ${i + 1}`,
    subTasks: Array.from({ length: subTasksPerQuestion }, (_, j) => ({
      id: `q-${i + 1}-${j + 1}`,
      label: `${j + 1})`,
      prompt: `Teil ${j + 1}`,
    })),
  }))
}

function makeExam(overrides: Partial<Exam> & { id: string }): Exam {
  return {
    title: 'Testprüfung',
    subject: 'Math',
    year: 2024,
    questions: makeQuestions(8),
    ...overrides,
  }
}

test.describe('selectPrimaryExam', () => {
  test('returns null when no valid exam with questions exists', () => {
    expect(selectPrimaryExam([])).toBeNull()
    expect(
      selectPrimaryExam([
        makeExam({ id: 'zap-math-pruefung', generatedBy: undefined, questions: [] }),
      ])
    ).toBeNull()
  })

  test('ignores zero-question legacy rows and prefers official exams with questions', () => {
    const selected = selectPrimaryExam([
      makeExam({ id: 'math-2023-gemini', year: 2023, generatedBy: 'Gemini 3 Pro', questions: makeQuestions(8, 2) }),
      makeExam({ id: 'math-2023', year: 2023, generatedBy: undefined, questions: makeQuestions(8, 3) }),
      makeExam({ id: 'math-2023-claude', year: 2023, generatedBy: 'Claude Opus 4.5', questions: makeQuestions(2) }),
    ])

    expect(selected?.id).toBe('math-2023')
  })

  test('skips incomplete stub variants and zero-question legacy exams in favor of complete exams', () => {
    const selected = selectPrimaryExam([
      makeExam({ id: 'zap-math-pruefung', year: 2024, generatedBy: undefined, questions: [] }),
      makeExam({ id: 'math-2024-claude', year: 2024, generatedBy: 'Claude Opus 4.5', questions: makeQuestions(1) }),
      makeExam({ id: 'math-2024-gemini', year: 2024, generatedBy: 'Gemini 3 Pro', questions: makeQuestions(8, 2) }),
      makeExam({ id: 'math-2024-qwen', year: 2024, generatedBy: 'Qwen 3 Max', questions: makeQuestions(9, 3) }),
    ])

    expect(selected?.id).toBe('math-2024-gemini')
  })

  test('picks preferred complete variant when multiple full variants exist', () => {
    const selected = selectPrimaryExam([
      makeExam({ id: 'math-2025-qwen', year: 2025, generatedBy: 'Qwen 3 Max', questions: makeQuestions(9, 2) }),
      makeExam({ id: 'math-2025-gemini', year: 2025, generatedBy: 'Gemini 3 Pro', questions: makeQuestions(8, 2) }),
      makeExam({ id: 'math-2025-claude', year: 2025, generatedBy: 'Claude Opus 4.5', questions: makeQuestions(8, 2) }),
    ])

    expect(selected?.id).toBe('math-2025-claude')
  })
})
