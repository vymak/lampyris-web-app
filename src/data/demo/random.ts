/*
 * java.util.Random, bit for bit: the Android demo draws its sample data from `Random(42)`, so the web demo produces
 * exactly the same transactions for the same "today" only with the same generator (48-bit LCG, legacy nextInt and
 * nextDouble algorithms).
 */

const MULTIPLIER = 0x5deece66dn;
const ADDEND = 0xbn;
const MASK = (1n << 48n) - 1n;
const INT_MAX = 2147483647;

export class JavaRandom {
  private seed: bigint;

  constructor(seed: number | bigint) {
    this.seed = (BigInt(seed) ^ MULTIPLIER) & MASK;
  }

  /** The next [bits] random bits as a non-negative number (bits <= 31). */
  private next(bits: number): number {
    this.seed = (this.seed * MULTIPLIER + ADDEND) & MASK;
    return Number(this.seed >> BigInt(48 - bits));
  }

  /** Uniform in 0 until [bound] (exclusive), like Random.nextInt(int). */
  nextInt(bound: number): number {
    if (!(bound > 0)) throw new Error('bound must be positive');
    if ((bound & -bound) === bound) {
      // Power of two: the high bits.
      return Number((BigInt(bound) * BigInt(this.next(31))) >> 31n);
    }
    let bits: number;
    let value: number;
    do {
      bits = this.next(31);
      value = bits % bound;
      // Java rejects when bits - value + (bound - 1) overflows a 32-bit int.
    } while (bits - value + (bound - 1) > INT_MAX);
    return value;
  }

  /** Uniform in [0, 1), like Random.nextDouble(). */
  nextDouble(): number {
    const high = this.next(26);
    const low = this.next(27);
    return (high * 2 ** 27 + low) * 2 ** -53;
  }
}
