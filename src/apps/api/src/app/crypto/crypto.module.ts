import { Global, Module } from '@nestjs/common'

import { Aes256GcmPiiCipher } from '@/app/crypto/aes256-gcm-pii.cipher.js'
import { PII_CIPHER_PORT_TOKEN } from '@/shared-kernel/application/ports/pii-cipher.port.js'

@Global()
@Module({
  providers: [
    Aes256GcmPiiCipher,
    { provide: PII_CIPHER_PORT_TOKEN, useExisting: Aes256GcmPiiCipher },
  ],
  exports: [PII_CIPHER_PORT_TOKEN],
})
export class CryptoModule {}
