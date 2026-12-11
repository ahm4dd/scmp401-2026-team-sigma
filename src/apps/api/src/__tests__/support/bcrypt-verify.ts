import { timingSafeEqual } from 'node:crypto'

/**
 * Pure-TypeScript OpenBSD bcrypt (`$2a$`, `$2b$`, `$2y$`) verifier for E2E
 * fixture checks when the native `bcrypt` package is not yet installed in the
 * API workspace. Uses exact Blowfish initial P-array and S-box words derived
 * from the fractional hexadecimal digits of π and constant-time digest compare.
 */

const BCRYPT_ALPHABET = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const BCRYPT_HASH_PATTERN = /^\$(2[aby])\$(\d{2})\$([./A-Za-z0-9]{22})([./A-Za-z0-9]{31})$/u
const BCRYPT_MAX_PASSWORD_BYTES = 72
const BCRYPT_SALT_BYTES = 16
const BYTE_MASK = 255
const LOW_NIBBLE_MASK = 15
const SIX_BIT_MASK = 63
const TWO_BIT_MASK = 3
const UINT32_MASK = (1n << 32n) - 1n

const BCRYPT_MAGIC_BYTES = Buffer.from('OrpheanBeholderScryDoubt', 'ascii')
const BCRYPT_CIPHERTEXT_WORDS = Array.from({ length: 6 }, (_, index) =>
  BCRYPT_MAGIC_BYTES.readUInt32BE(index * 4),
)

const DECODE_TABLE = new Int8Array(128).fill(-1)
for (let i = 0; i < BCRYPT_ALPHABET.length; i += 1) {
  const codePoint = BCRYPT_ALPHABET.codePointAt(i)
  if (codePoint !== undefined) {
    DECODE_TABLE[codePoint] = i
  }
}

function computePiWords(count: number): Uint32Array {
  const bits = BigInt(count * 32 + 128)
  const scale = 1n << bits

  const arccot = (x: bigint): bigint => {
    const xSquared = x * x
    let term = scale / x
    let total = term
    let n = 1n
    while (term > 0n) {
      term /= xSquared
      n += 2n
      total = (n >> 1n) % 2n === 1n ? total - term / n : total + term / n
    }
    return total
  }

  const piScaled = 4n * (4n * arccot(5n) - arccot(239n))
  const fractional = piScaled - (3n << bits)
  const words = new Uint32Array(count)
  let shift = bits
  for (let i = 0; i < count; i += 1) {
    shift -= 32n
    words[i] = Number((fractional >> shift) & UINT32_MASK)
  }
  return words
}

const PI_WORDS = computePiWords(18 + 1024)
const INIT_P = PI_WORDS.subarray(0, 18)
const INIT_S = PI_WORDS.subarray(18, 18 + 1024)

function decodeChar(encoded: string, index: number): number {
  const codePoint = encoded.codePointAt(index)
  if (codePoint === undefined || codePoint >= DECODE_TABLE.length) {
    return -1
  }
  return DECODE_TABLE[codePoint] ?? -1
}

function decodeBcryptBase64(encoded: string, expectedLength: number): Uint8Array {
  const out = new Uint8Array(expectedLength)
  let outPos = 0
  let inPos = 0

  while (outPos < expectedLength && inPos < encoded.length) {
    const c1 = decodeChar(encoded, inPos++)
    const c2 = decodeChar(encoded, inPos++)
    if (c1 < 0 || c2 < 0) {
      throw new Error('Invalid bcrypt base64 salt encoding.')
    }
    out[outPos++] = ((c1 << 2) | (c2 >> 4)) & BYTE_MASK
    if (outPos >= expectedLength) {
      break
    }

    const c3 = decodeChar(encoded, inPos++)
    if (c3 < 0) {
      throw new Error('Invalid bcrypt base64 salt encoding.')
    }
    out[outPos++] = (((c2 & LOW_NIBBLE_MASK) << 4) | (c3 >> 2)) & BYTE_MASK
    if (outPos >= expectedLength) {
      break
    }

    const c4 = decodeChar(encoded, inPos++)
    if (c4 < 0) {
      throw new Error('Invalid bcrypt base64 salt encoding.')
    }
    out[outPos++] = (((c3 & TWO_BIT_MASK) << 6) | c4) & BYTE_MASK
  }

  return out
}

function encodeBcryptBase64(bytes: Uint8Array, length: number): string {
  let out = ''
  let pos = 0
  while (pos < length) {
    const b1 = bytes[pos++]!
    out += BCRYPT_ALPHABET[b1 >> 2]
    let c = (b1 & TWO_BIT_MASK) << 4
    if (pos >= length) {
      out += BCRYPT_ALPHABET[c]
      break
    }
    const b2 = bytes[pos++]!
    c |= b2 >> 4
    out += BCRYPT_ALPHABET[c]
    c = (b2 & LOW_NIBBLE_MASK) << 2
    if (pos >= length) {
      out += BCRYPT_ALPHABET[c]
      break
    }
    const b3 = bytes[pos++]!
    c |= b3 >> 6
    out += BCRYPT_ALPHABET[c]
    out += BCRYPT_ALPHABET[b3 & SIX_BIT_MASK]
  }
  return out
}

function nextWord(bytes: Uint8Array, state: { offset: number }): number {
  let word = 0
  for (let i = 0; i < 4; i += 1) {
    word = ((word << 8) | bytes[state.offset]!) >>> 0
    state.offset = (state.offset + 1) % bytes.length
  }
  return word
}

function feistel(s: Uint32Array, value: number): number {
  const b0 = s[(value >>> 24) & BYTE_MASK]!
  const b1 = s[256 + ((value >>> 16) & BYTE_MASK)]!
  const b2 = s[512 + ((value >>> 8) & BYTE_MASK)]!
  const b3 = s[768 + (value & BYTE_MASK)]!
  return (((b0 + b1) ^ b2) + b3) >>> 0
}

function encipher(
  p: Uint32Array,
  s: Uint32Array,
  xlInit: number,
  xrInit: number,
): [number, number] {
  let xl = xlInit >>> 0
  let xr = xrInit >>> 0

  for (let round = 0; round < 16; round += 1) {
    xl = (xl ^ p[round]!) >>> 0
    xr = (xr ^ feistel(s, xl)) >>> 0
    const nextXl = xr
    xr = xl
    xl = nextXl
  }

  // Undo the final Feistel swap and apply P[16] / P[17].
  const finalXr = (xl ^ p[16]!) >>> 0
  const finalXl = (xr ^ p[17]!) >>> 0
  return [finalXl, finalXr]
}

function expandKey(p: Uint32Array, s: Uint32Array, key: Uint8Array, salt: Uint8Array): void {
  const keyState = { offset: 0 }
  for (let i = 0; i < 18; i += 1) {
    p[i] = (p[i]! ^ nextWord(key, keyState)) >>> 0
  }

  const saltState = { offset: 0 }
  let l = 0
  let r = 0
  for (let i = 0; i < 18; i += 2) {
    l = (l ^ nextWord(salt, saltState)) >>> 0
    r = (r ^ nextWord(salt, saltState)) >>> 0
    ;[l, r] = encipher(p, s, l, r)
    p[i] = l
    p[i + 1] = r
  }

  for (let i = 0; i < 1024; i += 2) {
    l = (l ^ nextWord(salt, saltState)) >>> 0
    r = (r ^ nextWord(salt, saltState)) >>> 0
    ;[l, r] = encipher(p, s, l, r)
    s[i] = l
    s[i + 1] = r
  }
}

function expandKeyNoSalt(p: Uint32Array, s: Uint32Array, data: Uint8Array): void {
  const state = { offset: 0 }
  for (let i = 0; i < 18; i += 1) {
    p[i] = (p[i]! ^ nextWord(data, state)) >>> 0
  }

  let l = 0
  let r = 0
  for (let i = 0; i < 18; i += 2) {
    ;[l, r] = encipher(p, s, l, r)
    p[i] = l
    p[i + 1] = r
  }

  for (let i = 0; i < 1024; i += 2) {
    ;[l, r] = encipher(p, s, l, r)
    s[i] = l
    s[i + 1] = r
  }
}

export function verifyBcryptHash(password: string, hash: string): boolean {
  const match = BCRYPT_HASH_PATTERN.exec(hash)
  if (!match) {
    return false
  }

  const [, version, costText, saltEncoded] = match
  const cost = Number(costText)
  if (cost < 4 || cost > 31) {
    return false
  }

  // OpenBSD $2b$ truncates passwords to 72 UTF-8 bytes and appends a NUL terminator.
  const rawPassword = Buffer.from(password, 'utf8').subarray(0, BCRYPT_MAX_PASSWORD_BYTES)
  const keyBytes = new Uint8Array(Math.min(rawPassword.length + 1, BCRYPT_MAX_PASSWORD_BYTES + 1))
  keyBytes.set(rawPassword)

  const saltBytes = decodeBcryptBase64(saltEncoded!, BCRYPT_SALT_BYTES)
  const p = new Uint32Array(INIT_P)
  const s = new Uint32Array(INIT_S)

  expandKey(p, s, keyBytes, saltBytes)

  const rounds = 1 << cost
  for (let i = 0; i < rounds; i += 1) {
    expandKeyNoSalt(p, s, keyBytes)
    expandKeyNoSalt(p, s, saltBytes)
  }

  const cdata = new Uint32Array(BCRYPT_CIPHERTEXT_WORDS)
  for (let i = 0; i < 64; i += 1) {
    for (let j = 0; j < 6; j += 2) {
      ;[cdata[j], cdata[j + 1]] = encipher(p, s, cdata[j]!, cdata[j + 1]!)
    }
  }

  const digestBytes = new Uint8Array(24)
  for (let i = 0; i < 6; i += 1) {
    const word = cdata[i]!
    digestBytes[i * 4] = (word >>> 24) & BYTE_MASK
    digestBytes[i * 4 + 1] = (word >>> 16) & BYTE_MASK
    digestBytes[i * 4 + 2] = (word >>> 8) & BYTE_MASK
    digestBytes[i * 4 + 3] = word & BYTE_MASK
  }

  // Standard bcrypt omits the 24th byte and encodes 23 bytes into 31 radix-64 chars.
  const computed = `$${version}$${costText}$${saltEncoded}${encodeBcryptBase64(digestBytes, 23)}`
  return timingSafeEqual(Buffer.from(computed, 'utf8'), Buffer.from(hash, 'utf8'))
}
