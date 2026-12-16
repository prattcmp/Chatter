/**
 * How much of the page an on-screen keyboard hides before we count it as
 * open, in CSS pixels. More than Safari's toolbars change by, and less than
 * any keyboard (a phone's is about 260px or more).
 */
export const KEYBOARD_MIN_HEIGHT = 150

/**
 * Whether an on-screen keyboard is covering the page. On iOS the keyboard
 * leaves the layout viewport alone and only shrinks the visual viewport, so
 * compare the two. `visibleHeight` is visualViewport.height, which also
 * shrinks when pinch-zoomed in; times `scale` it's back in layout pixels.
 */
export function keyboardOpen(layoutHeight: number, visibleHeight: number, scale = 1) {
  return layoutHeight - visibleHeight * scale > KEYBOARD_MIN_HEIGHT
}
