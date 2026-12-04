export type AuthErrorCode = "INVALID_CREDENTIALS" | "LOCKED" | "VALIDATION" | "EMAIL_TAKEN" | "FORBIDDEN" | "NOT_FOUND";

/** An expected authentication or authorization failure. Its message is safe to show. */
export class AuthError extends Error {
  constructor(
    public readonly code: AuthErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}
