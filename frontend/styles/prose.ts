import { tagText } from './text'

/** The centered card on the error pages. */
export const prose = {
  screen:
    'flex min-h-[calc(100vh-var(--banner-space))] flex-col items-center justify-center px-6 pt-[104px] pb-14',
  // Children rise in one after another (unless reduced motion is preferred).
  card: 'w-[580px] max-w-full rounded-card border border-line-2 bg-card px-[46px] pt-[42px] pb-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_36px_70px_-46px_rgba(10,10,11,0.45)] max-[880px]:px-7 max-[880px]:pt-[34px] max-[880px]:pb-5 dark:shadow-[0_36px_80px_-50px_rgba(0,0,0,0.8)] motion-safe:*:animate-rise motion-safe:[&>:nth-child(2)]:[animation-delay:0.1s] motion-safe:[&>:nth-child(3)]:[animation-delay:0.2s] motion-safe:[&>:nth-child(4)]:[animation-delay:0.3s] motion-safe:[&>:nth-child(5)]:[animation-delay:0.4s] motion-safe:[&>:nth-child(6)]:[animation-delay:0.5s]',
  top: 'flex items-center justify-between border-b border-line pb-[22px]',
  // Pass a text color alongside, e.g. [prose.status, 'text-ok'].
  status: `inline-flex items-center gap-2 ${tagText}`,
  // A ring with a filled center, in the current text color.
  dot: 'relative size-[7px] rounded-full border-[1.5px] border-current after:absolute after:inset-[1.5px] after:rounded-full after:bg-current',
  lead: 'mt-[26px] flex flex-col text-px-34 leading-[1.12] font-normal tracking-[0.2px] text-balance max-[880px]:text-px-30',
  paragraph: 'mt-4 text-sm leading-[1.6] text-pretty text-ink-2',
}
