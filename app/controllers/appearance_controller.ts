/**
 * Settings → Appearance: the theme and text size. Both are kept on the
 * device (frontend/lib/theme.ts and text_size.ts), so the page needs no data
 * from here; the route only puts it behind sign-in with the rest of Settings.
 */
export default class AppearanceController {
  async show() {
    return {}
  }
}
