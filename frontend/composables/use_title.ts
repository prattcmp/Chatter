import { onBeforeUnmount, toValue, watchEffect, type MaybeRefOrGetter } from 'vue'

const APP_NAME = import.meta.env.VITE_APP_NAME || 'Chatter'

/** Sets the document title ("Security - Chatter") while the component is shown. */
export function useTitle(title: MaybeRefOrGetter<string | null | undefined>) {
  watchEffect(() => {
    const value = toValue(title)
    document.title = value ? `${value} - ${APP_NAME}` : APP_NAME
  })
  onBeforeUnmount(() => (document.title = APP_NAME))
}
