<script setup lang="ts">
/**
 * A message's body. HTML mail (already cleaned, see
 * shared/mail/message_html.ts) is drawn in a sandboxed frame that runs no
 * scripts and may load nothing from elsewhere: its own policy allows only
 * inline styles and pictures that came with the message. Links open in the
 * browser, never in this app.
 *
 * The frame may share this origin (allow-same-origin, no allow-scripts) so
 * it can be sized to its content; with no scripts, that gives the mail
 * nothing to act with.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { FIT_STYLES, fitMail } from '~/mail/lib/mail_fit'
import { MAIL_FRAME, fillMailFrame } from '~/mail/lib/mail_frame'

const props = defineProps<{ html: string | null; text: string }>()

const frame = ref<HTMLIFrameElement | null>(null)
const height = ref(48)
let observer: ResizeObserver | null = null

const STYLES = `${FIT_STYLES}
  html,body{margin:0;padding:0;background:#fff;color:#15112b}
  body>:first-child{margin-top:0}
  body>:last-child{margin-bottom:0}
  body{padding:16px;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}
  img{max-width:100%;height:auto}
  table{max-width:100%}
  blockquote{margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex;color:#555}
  a{color:#4a63e8}`

function draw() {
  if (!frame.value || !props.html) return
  if (fillMailFrame(frame.value, STYLES, props.html)) fit()
}
// The same message again with its pictures.
watch(() => props.html, draw, { flush: 'post' })

/**
 * The frame is as tall as the mail, fitted to its width: the page scrolls,
 * never the mail inside it. Fitted again when the frame's width changes (a
 * phone turned, a pane resized) or the mail's height does (a picture came).
 */
function fit() {
  const measure = () => {
    const doc = frame.value?.contentDocument
    if (doc?.body) height.value = Math.max(48, fitMail(doc))
  }
  measure()
  observer?.disconnect()
  const doc = frame.value?.contentDocument
  if (!doc?.body) return
  observer = new ResizeObserver(measure)
  observer.observe(doc.documentElement)
  observer.observe(doc.body)
}

onBeforeUnmount(() => observer?.disconnect())

/** Plain text with its web addresses as links (nothing else becomes markup). */
const URL_PATTERN = /(https?:\/\/[^\s<>"')\]]+)/g
const parts = computed(() =>
  props.text.split('\n').map((line) => ({
    quoted: line.startsWith('>'),
    pieces: line.split(URL_PATTERN).map((piece, index) => ({ link: index % 2 === 1, piece })),
  }))
)
</script>

<template>
  <div v-if="html" class="overflow-hidden rounded-card border border-line bg-[#fff]">
    <iframe
      ref="frame"
      :src="MAIL_FRAME"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerpolicy="no-referrer"
      title="Message"
      class="block w-full border-0"
      :style="{ height: `${height}px` }"
      data-testid="message-html"
      @load="draw"
    />
  </div>
  <div
    v-else
    class="rounded-card border border-line bg-card p-4 text-px-14.5 leading-relaxed break-words whitespace-pre-wrap text-ink"
    data-testid="message-text"
  >
    <template v-for="(line, i) in parts" :key="i"
      ><span :class="line.quoted ? 'text-muted' : ''"
        ><template v-for="(part, j) in line.pieces" :key="j"
          ><a
            v-if="part.link"
            :href="part.piece"
            target="_blank"
            rel="noopener noreferrer"
            class="text-brand underline"
            >{{ part.piece }}</a
          ><template v-else>{{ part.piece }}</template></template
        ></span
      >{{ i < parts.length - 1 ? '\n' : '' }}</template
    >
  </div>
</template>
