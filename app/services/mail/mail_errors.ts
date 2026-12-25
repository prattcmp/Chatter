/** Sending mail failed in a way to tell the person (see app/exceptions/handler.ts). */
export class NoRecipientsError extends Error {
  constructor() {
    super('Add at least one recipient.')
  }
}

/** Nothing to send it from yet: the person has to pick or add a mail account. */
export class NoSenderError extends Error {
  constructor() {
    super('Choose a mail account to send it from.')
  }
}

export class SendFailedError extends Error {
  constructor(reason: string) {
    super(`Couldn't send it: ${reason}`)
  }
}
