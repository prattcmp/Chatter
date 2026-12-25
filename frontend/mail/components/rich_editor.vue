<script setup lang="ts">
/**
 * The composer's text: formatted, with a toolbar for bold, italics,
 * underline, strikethrough, lists, quotes and links (and the usual keys:
 * ⌘/Ctrl+B, I, U). It edits a small, safe set of HTML
 * (shared/compose_html.ts); pasted text keeps only that, and the server
 * cleans it again before saving or sending.
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Bold,
  Italic,
  Link,
  List,
  ListOrdered,
  RemoveFormatting,
  Strikethrough,
  TextQuote,
  Underline,
} from '@lucide/vue'
import { COMPOSE_TAGS, escapeHtml } from '@shared/mail/compose_html'
import { ask } from '~/mail/lib/ask'

const model = defineModel<string>({ required: true })
defineProps<{ placeholder?: string }>()

const editor = ref<HTMLDivElement | null>(null)
/** Where the cursor last was in the editor, to put things there after a menu took focus. */
let saved: Range | null = null
const active = ref<Record<string, boolean>>({})

/* ------------------------------ Model <-> page ----------------------------- */

/**
 * The app's policy (no inline styles) stops a style attribute from applying
 * when it comes in as HTML, though it stays in the text: apply each one.
 */
function setHtml(html: string) {
  if (!editor.value) return
  editor.value.innerHTML = html
  for (const element of editor.value.querySelectorAll<HTMLElement>('[style]')) {
    element.style.cssText = element.getAttribute('style') ?? ''
  }
}

function emit() {
  if (!editor.value) return
  const html = editor.value.innerHTML
  if (html !== model.value) model.value = html
}

watch(model, (html) => {
  if (editor.value && html !== editor.value.innerHTML) setHtml(html)
})

onMounted(() => {
  setHtml(model.value)
  document.addEventListener('selectionchange', onSelection)
  // Paragraphs as <div>, as every browser can agree on.
  try {
    document.execCommand('defaultParagraphSeparator', false, 'div')
  } catch {
    // Not supported: the browser's own default.
  }
})
onBeforeUnmount(() => document.removeEventListener('selectionchange', onSelection))

function inEditor(node: Node | null) {
  return Boolean(node && editor.value?.contains(node))
}

function onSelection() {
  const selection = document.getSelection()
  if (!selection?.rangeCount || !inEditor(selection.anchorNode)) return
  saved = selection.getRangeAt(0).cloneRange()
  active.value = {
    bold: document.queryCommandState('bold'),
    italic: document.queryCommandState('italic'),
    underline: document.queryCommandState('underline'),
    strikeThrough: document.queryCommandState('strikeThrough'),
    insertUnorderedList: document.queryCommandState('insertUnorderedList'),
    insertOrderedList: document.queryCommandState('insertOrderedList'),
  }
}

function restore() {
  editor.value?.focus()
  if (!saved) return
  const selection = document.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(saved)
}

/* --------------------------------- Toolbar --------------------------------- */

function run(command: string, value?: string) {
  restore()
  document.execCommand(command, false, value)
  onSelection()
  emit()
}

function quote() {
  restore()
  const inQuote = (() => {
    let node: Node | null = document.getSelection()?.anchorNode ?? null
    while (node && node !== editor.value) {
      if ((node as Element).tagName === 'BLOCKQUOTE') return true
      node = node.parentNode
    }
    return false
  })()
  document.execCommand(
    inQuote ? 'outdent' : 'formatBlock',
    false,
    inQuote ? undefined : 'blockquote'
  )
  emit()
}

async function link() {
  restore()
  const current = (() => {
    let node: Node | null = document.getSelection()?.anchorNode ?? null
    while (node && node !== editor.value) {
      if ((node as Element).tagName === 'A') return (node as HTMLAnchorElement).getAttribute('href')
      node = node.parentNode
    }
    return null
  })()
  const keep = saved?.cloneRange() ?? null
  const answer = await ask('Link to', {
    label: 'Web address',
    value: current ?? 'https://',
    action: current ? 'Change link' : 'Add link',
  })
  saved = keep
  if (answer === null) return
  restore()
  const url = answer.trim()
  if (!url || url === 'https://') {
    document.execCommand('unlink')
  } else {
    const href = /^(https?:|mailto:)/i.test(url)
      ? url
      : url.includes('@') && !url.includes('/')
        ? `mailto:${url}`
        : `https://${url}`
    if (document.getSelection()?.isCollapsed) {
      document.execCommand(
        'insertHTML',
        false,
        `<a href="${escapeHtml(href)}">${escapeHtml(url)}</a>`
      )
    } else {
      document.execCommand('createLink', false, href)
    }
  }
  emit()
}

const TOOLS = [
  { key: 'bold', label: 'Bold (⌘B)', icon: Bold, action: () => run('bold') },
  { key: 'italic', label: 'Italic (⌘I)', icon: Italic, action: () => run('italic') },
  { key: 'underline', label: 'Underline (⌘U)', icon: Underline, action: () => run('underline') },
  {
    key: 'strikeThrough',
    label: 'Strikethrough',
    icon: Strikethrough,
    action: () => run('strikeThrough'),
  },
  {
    key: 'insertUnorderedList',
    label: 'Bulleted list',
    icon: List,
    action: () => run('insertUnorderedList'),
  },
  {
    key: 'insertOrderedList',
    label: 'Numbered list',
    icon: ListOrdered,
    action: () => run('insertOrderedList'),
  },
  { key: 'quote', label: 'Quote', icon: TextQuote, action: quote },
  { key: 'link', label: 'Link', icon: Link, action: link },
  {
    key: 'removeFormat',
    label: 'Remove formatting',
    icon: RemoveFormatting,
    action: () => run('removeFormat'),
  },
]

/* ---------------------------------- Paste ---------------------------------- */

const ALLOWED = new Set<string>(COMPOSE_TAGS.map((tag) => tag.toUpperCase()))

/** Keeps only the editor's own tags (and safe links) from pasted HTML. */
function clean(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent ?? '')
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const element = node as Element
    const tag = element.tagName
    if (['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'META', 'IMG', 'IFRAME'].includes(tag)) return ''
    const inner = Array.from(element.childNodes).map(walk).join('')
    if (tag === 'BR') return '<br>'
    if (/^H[1-6]$/.test(tag) || tag === 'TR') return `<div>${inner}</div>`
    if (!ALLOWED.has(tag)) return inner
    const name = tag.toLowerCase()
    if (name === 'a') {
      const href = element.getAttribute('href') ?? ''
      return /^(https?:|mailto:)/i.test(href) ? `<a href="${escapeHtml(href)}">${inner}</a>` : inner
    }
    return `<${name}>${inner}</${name}>`
  }
  return Array.from(doc.body.childNodes).map(walk).join('')
}

function onPaste(event: ClipboardEvent) {
  const data = event.clipboardData
  if (!data) return
  event.preventDefault()
  const html = data.getData('text/html')
  const text = data.getData('text/plain')
  const content = html ? clean(html) : escapeHtml(text).replace(/\r?\n/g, '<br>')
  document.execCommand('insertHTML', false, content)
  emit()
}

/* ------------------------------ For the composer ---------------------------- */

/** Puts plain text where the cursor was (a template). */
function insertText(text: string) {
  restore()
  const html = escapeHtml(text).replace(/\r?\n/g, '<br>')
  document.execCommand('insertHTML', false, html)
  emit()
}

/** Swaps the signature block (or adds one above the quote, or at the end; '' removes it). */
function setSignature(html: string) {
  const root = editor.value
  if (!root) return
  const current = root.querySelector('[data-signature]')
  if (current) {
    if (html) current.outerHTML = html
    else current.remove()
  } else if (html) {
    const block = document.createElement('div')
    block.innerHTML = html
    const node = block.firstElementChild!
    const quoteStart = Array.from(root.children).find(
      (child) =>
        child.tagName === 'BLOCKQUOTE' ||
        /^(On .+ wrote:|-{5,} Forwarded message)/.test(child.textContent ?? '')
    )
    root.insertBefore(node, quoteStart ?? null)
  }
  emit()
}

/** Focus at the very start (a reply: above the quote), or where it was. */
async function focus(atStart = false) {
  await nextTick()
  const root = editor.value
  if (!root) return
  root.focus()
  if (atStart) {
    const range = document.createRange()
    range.setStart(root, 0)
    range.collapse(true)
    const selection = document.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
}

defineExpose({ insertText, setSignature, focus })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      class="flex shrink-0 gap-0.5 overflow-x-auto [scrollbar-width:none] border-b border-line px-3 py-1 min-[721px]:px-5"
      role="toolbar"
      aria-label="Formatting"
      data-testid="format-toolbar"
    >
      <button
        v-for="tool in TOOLS"
        :key="tool.key"
        type="button"
        :title="tool.label"
        :aria-label="tool.label"
        :aria-pressed="active[tool.key] ?? undefined"
        class="grid size-8 shrink-0 cursor-pointer place-items-center rounded-ui text-muted hover:bg-paper hover:text-ink aria-pressed:bg-[color-mix(in_oklab,var(--brand)_14%,var(--card))] aria-pressed:text-ink"
        :data-testid="`format-${tool.key}`"
        @mousedown.prevent
        @click="tool.action"
      >
        <component :is="tool.icon" :size="15" />
      </button>
    </div>
    <div
      ref="editor"
      contenteditable="true"
      role="textbox"
      aria-multiline="true"
      aria-label="Message"
      :data-placeholder="placeholder"
      class="rich-editor min-h-[200px] flex-1 overflow-y-auto bg-card px-4 py-4 text-px-14.5 leading-relaxed break-words text-ink focus:outline-none min-[721px]:px-6 pointer-coarse:text-touch"
      data-testid="body"
      @input="emit"
      @paste="onPaste"
      @blur="emit"
    />
  </div>
</template>

<style scoped>
.rich-editor:empty::before {
  content: attr(data-placeholder);
  color: var(--subtle);
  pointer-events: none;
}
.rich-editor :deep(blockquote) {
  margin: 0 0 0 0.8ex;
  border-left: 2px solid var(--line-2);
  padding-left: 1ex;
  color: var(--muted);
}
.rich-editor :deep(ul) {
  list-style: disc;
  padding-left: 1.5em;
}
.rich-editor :deep(ol) {
  list-style: decimal;
  padding-left: 1.5em;
}
.rich-editor :deep(a) {
  color: var(--brand);
  text-decoration: underline;
}
</style>
