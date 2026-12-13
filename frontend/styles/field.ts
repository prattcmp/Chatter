/**
 * Form field: label, input, hint and error stacked.
 *
 * Inputs are 16px on touch screens: iOS zooms into any focused field smaller
 * than that and stays zoomed, cutting off the right side of the page.
 */
export const field = {
  wrapper: 'flex flex-col gap-1.5',
  label: 'text-[13px] font-medium text-ink',
  input:
    'h-10 rounded-ui border border-line-2 bg-field px-3 text-sm pointer-coarse:text-base text-ink shadow-[0_1px_1px_rgba(10,10,11,0.03)] transition-[border-color,box-shadow] duration-150 placeholder:text-subtle focus:border-brand focus:shadow-[0_0_0_3px_var(--ring)] focus:outline-none data-[native-focus]:border-brand data-[native-focus]:shadow-[0_0_0_3px_var(--ring)] aria-invalid:border-danger autofill:shadow-[inset_0_0_0_1000px_var(--field)] autofill:[-webkit-text-fill-color:var(--ink)] autofill:caret-ink autofill:[transition:background-color_9999s_ease-in-out_0s]',
  hint: 'text-[12.5px] text-pretty text-muted',
  error: 'text-[12.5px] text-danger',
}
