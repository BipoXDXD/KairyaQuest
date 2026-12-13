import { expect, it } from 'vitest'
import { sizeChoices } from './sizeChoices'

it.each([
  [0, []],
  [4, []],
  [5, [[10, 5]]],
  [9, [[10, 9]]],
  [10, [[10, 10]]],
  [
    14,
    [
      [10, 10],
      [20, 14],
    ],
  ],
  [
    20,
    [
      [10, 10],
      [20, 20],
    ],
  ],
  [
    24,
    [
      [10, 10],
      [20, 20],
      [30, 24],
    ],
  ],
  [
    30,
    [
      [10, 10],
      [20, 20],
      [30, 30],
    ],
  ],
  [
    900,
    [
      [10, 10],
      [20, 20],
      [30, 30],
    ],
  ],
])('%i cartões', (available, expected) => {
  expect(sizeChoices(available).map((choice) => [choice.requested, choice.actual])).toEqual(
    expected,
  )
})
