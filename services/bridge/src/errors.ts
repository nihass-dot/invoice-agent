/** A step that did not work: one fixed word, never text from a response. `retryable` tells the workflow what to do. */
export class StepError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, retryable: boolean) {
    super(code);
    this.name = "StepError";
    this.code = code;
    this.retryable = retryable;
  }
}
