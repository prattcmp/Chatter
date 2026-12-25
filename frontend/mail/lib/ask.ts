/**
 * Asking for one line of text (a label's name, a link's address) in the
 * app's own small dialog.
 */
import { reactive } from 'vue'

type Question = {
  title: string
  label: string
  value: string
  action: string
  resolve: (answer: string | null) => void
}

export const question = reactive<{ current: Question | null }>({ current: null })

/** Resolves to what they typed (trimmed), or null if they cancelled. */
export function ask(
  title: string,
  options: { label?: string; value?: string; action?: string } = {}
) {
  question.current?.resolve(null)
  return new Promise<string | null>((resolve) => {
    question.current = {
      title,
      label: options.label ?? title,
      value: options.value ?? '',
      action: options.action ?? 'OK',
      resolve: (answer) => {
        question.current = null
        resolve(answer === null ? null : answer.trim())
      },
    }
  })
}
