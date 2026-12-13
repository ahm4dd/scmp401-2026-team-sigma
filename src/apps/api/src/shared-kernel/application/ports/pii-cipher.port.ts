export const PII_CIPHER_PORT_TOKEN = Symbol('PII_CIPHER_PORT_TOKEN')

export interface PiiCipherOptions {
  readonly aad?: string
}

/**
 * Application-layer AES-256-GCM PII encryption port (`v1:<iv>:<tag>:<ciphertext>`,
 * SR-1, NFR Security-Storage). Provided globally by `CryptoModule`.
 */
export interface PiiCipherPort {
  encrypt(plaintext: string, options?: PiiCipherOptions): string
  decrypt(envelope: string, options?: PiiCipherOptions): string
}
