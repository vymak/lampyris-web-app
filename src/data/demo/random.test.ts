import { describe, expect, it } from 'vitest';
import { JavaRandom } from './random';

describe('JavaRandom', () => {
  it('produces the same sequence as java.util.Random(42)', () => {
    // Printed by a JVM: new Random(42), per line nextInt(821) nextDouble() nextInt(100) nextInt(64) nextInt(2491).
    const expected = [
      '808 0.05466526274716077 84 19 1947',
      '113 0.7077105889551186 93 57 1245',
      '614 0.3816430907807956 32 29 1625',
      '313 0.998178600062844 63 27 263',
      '39 0.9306311813975403 58 11 1320',
      '574 0.338307935145014 85 52 963',
    ];
    const random = new JavaRandom(42);
    const actual = expected.map(
      () => `${random.nextInt(821)} ${random.nextDouble()} ${random.nextInt(100)} ${random.nextInt(64)} ${random.nextInt(2491)}`,
    );
    expect(actual).toEqual(expected);
  });
});
