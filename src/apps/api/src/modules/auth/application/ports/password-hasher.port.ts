export const PASSWORD_HASHER_TOKEN = Symbol('PASSWORD_HASHER_TOKEN')

export interface PasswordHasherPort {
  hash(password: string): Promise<string>
  compare(password: string, hash: string): Promise<boolean>
  /** Runs a constant-cost BCrypt comparison when an email does not exist to equalize timing. */
  dummyCompare(password: string): Promise<void>
}
