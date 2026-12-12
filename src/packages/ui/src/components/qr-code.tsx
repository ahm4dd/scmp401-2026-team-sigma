import { cn } from '@/lib/cn.js'

const utf8Encoder = new TextEncoder()

interface QrVersionSpec {
  readonly version: number
  readonly ecPerBlock: number
  readonly g1Blocks: number
  readonly g1Data: number
  readonly g2Blocks: number
  readonly g2Data: number
  readonly alignmentCenters: readonly number[]
}

// ISO/IEC 18004 Table 9 & Table E.1 — Error Correction Level M, Versions 1..12 (up to 287 UTF-8 bytes)
const QR_LEVEL_M_VERSIONS: readonly QrVersionSpec[] = [
  {
    version: 1,
    ecPerBlock: 10,
    g1Blocks: 1,
    g1Data: 16,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [],
  },
  {
    version: 2,
    ecPerBlock: 16,
    g1Blocks: 1,
    g1Data: 28,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 18],
  },
  {
    version: 3,
    ecPerBlock: 26,
    g1Blocks: 1,
    g1Data: 44,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 22],
  },
  {
    version: 4,
    ecPerBlock: 18,
    g1Blocks: 2,
    g1Data: 32,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 26],
  },
  {
    version: 5,
    ecPerBlock: 24,
    g1Blocks: 2,
    g1Data: 43,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 30],
  },
  {
    version: 6,
    ecPerBlock: 16,
    g1Blocks: 4,
    g1Data: 27,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 34],
  },
  {
    version: 7,
    ecPerBlock: 18,
    g1Blocks: 4,
    g1Data: 31,
    g2Blocks: 0,
    g2Data: 0,
    alignmentCenters: [6, 22, 38],
  },
  {
    version: 8,
    ecPerBlock: 22,
    g1Blocks: 2,
    g1Data: 38,
    g2Blocks: 2,
    g2Data: 39,
    alignmentCenters: [6, 24, 42],
  },
  {
    version: 9,
    ecPerBlock: 22,
    g1Blocks: 3,
    g1Data: 36,
    g2Blocks: 2,
    g2Data: 37,
    alignmentCenters: [6, 26, 46],
  },
  {
    version: 10,
    ecPerBlock: 26,
    g1Blocks: 4,
    g1Data: 43,
    g2Blocks: 1,
    g2Data: 44,
    alignmentCenters: [6, 28, 50],
  },
  {
    version: 11,
    ecPerBlock: 30,
    g1Blocks: 1,
    g1Data: 50,
    g2Blocks: 4,
    g2Data: 51,
    alignmentCenters: [6, 30, 54],
  },
  {
    version: 12,
    ecPerBlock: 22,
    g1Blocks: 6,
    g1Data: 36,
    g2Blocks: 2,
    g2Data: 37,
    alignmentCenters: [6, 32, 58],
  },
]

function gfMultiply(a: number, b: number): number {
  let result = 0
  let left = a
  let right = b
  for (let i = 0; i < 8; i += 1) {
    if ((right & 1) !== 0) {
      result ^= left
    }
    const highBit = (left & 128) !== 0
    left = (left << 1) & 255
    if (highBit) {
      // GF(256) primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D -> low byte 29)
      left ^= 29
    }
    right >>= 1
  }
  return result
}

function buildGeneratorPolynomial(degree: number): Uint8Array {
  const poly = new Uint8Array(degree)
  poly[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      const current = poly[j] ?? 0
      const next = j + 1 < degree ? (poly[j + 1] ?? 0) : 0
      poly[j] = gfMultiply(current, root) ^ next
    }
    root = gfMultiply(root, 2)
  }
  return poly
}

function computeReedSolomonEc(data: Uint8Array, ecLength: number): Uint8Array {
  const generator = buildGeneratorPolynomial(ecLength)
  const remainder = new Uint8Array(ecLength)
  for (const byte of data) {
    const factor = byte ^ (remainder[0] ?? 0)
    remainder.copyWithin(0, 1)
    remainder[ecLength - 1] = 0
    for (let j = 0; j < ecLength; j += 1) {
      remainder[j] = (remainder[j] ?? 0) ^ gfMultiply(generator[j] ?? 0, factor)
    }
  }
  return remainder
}

function selectVersion(byteLength: number): QrVersionSpec {
  for (const spec of QR_LEVEL_M_VERSIONS) {
    const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
    const headerBits = 4 + (spec.version <= 9 ? 8 : 16)
    const maxBytes = Math.floor((totalData * 8 - headerBits) / 8)
    if (byteLength <= maxBytes) {
      return spec
    }
  }
  throw new RangeError('QR code payload exceeds maximum supported byte capacity (287 bytes).')
}

function encodeDataCodewords(bytes: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const totalData = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
  const bits: number[] = []
  const pushBits = (value: number, count: number) => {
    for (let i = count - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1)
    }
  }

  // Byte mode indicator (0100) + length
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const byte of bytes) {
    pushBits(byte, 8)
  }

  // Terminator (up to 4 zero bits) + zero-pad to byte boundary
  const capacityBits = totalData * 8
  const terminator = Math.min(4, capacityBits - bits.length)
  pushBits(0, terminator)
  while (bits.length % 8 !== 0) {
    bits.push(0)
  }

  const codewords = new Uint8Array(totalData)
  let offset = 0
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | (bits[i + j] ?? 0)
    }
    codewords[offset] = byte
    offset += 1
  }

  // ISO/IEC 18004 pad codewords: 0xEC (236) and 0x11 (17)
  const padBytes = [236, 17] as const
  let padIndex = 0
  while (offset < totalData) {
    codewords[offset] = padBytes[padIndex % 2] ?? 236
    offset += 1
    padIndex += 1
  }
  return codewords
}

function interleaveCodewords(data: Uint8Array, spec: QrVersionSpec): Uint8Array {
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let cursor = 0

  for (let b = 0; b < spec.g1Blocks; b += 1) {
    const slice = data.subarray(cursor, cursor + spec.g1Data)
    dataBlocks.push(slice)
    ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock))
    cursor += spec.g1Data
  }
  for (let b = 0; b < spec.g2Blocks; b += 1) {
    const slice = data.subarray(cursor, cursor + spec.g2Data)
    dataBlocks.push(slice)
    ecBlocks.push(computeReedSolomonEc(slice, spec.ecPerBlock))
    cursor += spec.g2Data
  }

  const maxDataLen = Math.max(spec.g1Data, spec.g2Data)
  const totalLen = data.length + (spec.g1Blocks + spec.g2Blocks) * spec.ecPerBlock
  const result = new Uint8Array(totalLen)
  let out = 0

  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) {
        result[out] = block[i] ?? 0
        out += 1
      }
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const ec of ecBlocks) {
      result[out] = ec[i] ?? 0
      out += 1
    }
  }
  return result
}

function computeFormatBits(mask: number): number {
  // Error correction level M = 00; BCH(15,5) generator 0x537 (1335), XOR mask 0x5412 (21522)
  const data = mask & 7
  let rem = data << 10
  for (let i = 14; i >= 10; i -= 1) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= 1335 << (i - 10)
    }
  }
  return ((data << 10) | rem) ^ 21_522
}

function computeVersionBits(version: number): number {
  // Golay BCH(18,6) generator 0x1F25 (7973)
  let rem = version << 12
  for (let i = 17; i >= 12; i -= 1) {
    if (((rem >>> i) & 1) !== 0) {
      rem ^= 7973 << (i - 12)
    }
  }
  return (version << 12) | rem
}

function shouldFlipMask(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0
    case 1:
      return row % 2 === 0
    case 2:
      return col % 3 === 0
    case 3:
      return (row + col) % 3 === 0
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0
    default:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0
  }
}

function scorePenalty(modules: Uint8Array, size: number): number {
  let penalty = 0
  const get = (r: number, c: number) => modules[r * size + c] ?? 0

  // Rule 1: runs of 5+ same-color modules
  for (let r = 0; r < size; r += 1) {
    let runColor = get(r, 0)
    let runLen = 1
    for (let c = 1; c < size; c += 1) {
      const color = get(r, c)
      if (color === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) {
          penalty += 3 + (runLen - 5)
        }
        runColor = color
        runLen = 1
      }
    }
    if (runLen >= 5) {
      penalty += 3 + (runLen - 5)
    }
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = get(0, c)
    let runLen = 1
    for (let r = 1; r < size; r += 1) {
      const color = get(r, c)
      if (color === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) {
          penalty += 3 + (runLen - 5)
        }
        runColor = color
        runLen = 1
      }
    }
    if (runLen >= 5) {
      penalty += 3 + (runLen - 5)
    }
  }

  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const color = get(r, c)
      if (color === get(r, c + 1) && color === get(r + 1, c) && color === get(r + 1, c + 1)) {
        penalty += 3
      }
    }
  }

  // Rule 4: dark module balance
  let darkCount = 0
  for (const cell of modules) {
    darkCount += cell
  }
  const percent = (darkCount * 100) / (size * size)
  penalty += Math.floor(Math.abs(percent - 50) / 5) * 10

  return penalty
}

export interface QrMatrix {
  readonly size: number
  readonly modules: Uint8Array
}

/**
 * Generates an ISO/IEC 18004 QR Code matrix (Byte mode, Error Correction Level M).
 * Zero external dependencies — safe for strict `'self'` CSP inline SVG rendering.
 */
export function encodeQrMatrix(value: string): QrMatrix {
  const bytes = utf8Encoder.encode(value)
  const spec = selectVersion(bytes.length)
  const size = 17 + 4 * spec.version
  const codewords = interleaveCodewords(encodeDataCodewords(bytes, spec), spec)

  const baseModules = new Uint8Array(size * size)
  const isFunction = new Uint8Array(size * size)

  const setFunction = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      const idx = r * size + c
      baseModules[idx] = dark ? 1 : 0
      isFunction[idx] = 1
    }
  }

  // Finder patterns + separators
  const drawFinder = (topRow: number, leftCol: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4
        setFunction(topRow + dr, leftCol + dc, inOuter && (onBorder || inCenter))
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunction(6, i, i % 2 === 0)
    setFunction(i, 6, i % 2 === 0)
  }

  // Alignment patterns
  const centers = spec.alignmentCenters
  for (const r of centers) {
    for (const c of centers) {
      const overlapsFinder =
        (r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)
      if (overlapsFinder) {
        continue
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc))
          setFunction(r + dr, c + dc, dist !== 1)
        }
      }
    }
  }

  // Reserve format info & dark module
  for (let i = 0; i <= 8; i += 1) {
    setFunction(8, i, false)
    setFunction(i, 8, false)
  }
  for (let i = size - 8; i < size; i += 1) {
    setFunction(8, i, false)
    setFunction(i, 8, false)
  }
  setFunction(size - 8, 8, true)

  // Version info (Versions 7+)
  if (spec.version >= 7) {
    const versionBits = computeVersionBits(spec.version)
    for (let i = 0; i < 18; i += 1) {
      const dark = ((versionBits >>> i) & 1) !== 0
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunction(a, b, dark)
      setFunction(b, a, dark)
    }
  }

  // Place data bits in upward/downward 2-column zigzag (skipping vertical timing col 6)
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right -= 1
    }
    for (let step = 0; step < size; step += 1) {
      const row: number = upward ? size - 1 - step : step
      for (let offset = 0; offset < 2; offset += 1) {
        const col = right - offset
        const idx = row * size + col
        if (isFunction[idx] === 1) {
          continue
        }
        let dark = false
        if (bitIndex < totalBits) {
          const byte = codewords[bitIndex >>> 3] ?? 0
          dark = ((byte >>> (7 - (bitIndex & 7))) & 1) !== 0
          bitIndex += 1
        }
        baseModules[idx] = dark ? 1 : 0
      }
    }
    upward = !upward
  }

  // ISO/IEC 18004 Figure 25: bit 14 is MSB, bit 0 is LSB
  const writeFormatInfo = (target: Uint8Array, mask: number) => {
    const bits = computeFormatBits(mask)
    const write = (r: number, c: number, bitIndexFromLsb: number) => {
      target[r * size + c] = (bits >>> bitIndexFromLsb) & 1
    }
    for (let i = 0; i <= 5; i += 1) {
      write(8, i, 14 - i)
    }
    write(8, 7, 8)
    write(8, 8, 7)
    write(7, 8, 6)
    for (let i = 9; i < 15; i += 1) {
      write(14 - i, 8, 14 - i)
    }
    for (let i = 0; i < 7; i += 1) {
      write(size - 1 - i, 8, 14 - i)
    }
    for (let i = 7; i < 15; i += 1) {
      write(8, size - 15 + i, 14 - i)
    }
    target[(size - 8) * size + 8] = 1
  }

  let bestModules = baseModules
  let bestPenalty = Number.POSITIVE_INFINITY

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = new Uint8Array(baseModules)
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const idx = r * size + c
        if (isFunction[idx] === 0 && shouldFlipMask(mask, r, c)) {
          candidate[idx] = (candidate[idx] ?? 0) ^ 1
        }
      }
    }
    writeFormatInfo(candidate, mask)
    const penalty = scorePenalty(candidate, size)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestModules = candidate
    }
  }

  return { size, modules: bestModules }
}

export interface QrCodeProps {
  readonly value: string
  readonly label: string
  readonly quietZone?: number
  readonly className?: string
}

export function QrCode({ value, label, quietZone = 4, className }: QrCodeProps) {
  const { size, modules } = encodeQrMatrix(value)
  const viewSize = size + quietZone * 2

  const pathSegments: string[] = []
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (modules[row * size + col] === 1) {
        pathSegments.push(`M${col + quietZone},${row + quietZone}h1v1h-1z`)
      }
    }
  }

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${viewSize} ${viewSize}`}
      shapeRendering="crispEdges"
      className={cn('block h-full w-full', className)}
    >
      <rect width={viewSize} height={viewSize} fill="#FFFFFF" />
      <path d={pathSegments.join('')} fill="#1C1917" />
    </svg>
  )
}
