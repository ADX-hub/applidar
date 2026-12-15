import { expect, test } from 'vitest'
import { toCsv } from '../src/lib/csv'

test('quotes special characters and neutralises formulas', () => {
  expect(toCsv(['a', 'b'], [['x, "y"', '=HYPERLINK("http://evil")'], [null, '@cmd']]))
    .toBe('a,b\r\n"x, ""y""","\'=HYPERLINK(""http://evil"")"\r\n,\'@cmd')
})
