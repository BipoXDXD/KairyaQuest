import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { readSource } from '../../test/readSource'
import { LanternGlyph } from './LanternGlyph'

it('o export técnico da PWA conserva as formas originais da lanterna acesa', () => {
  const source = new DOMParser().parseFromString(
    readSource('public/icons/lantern.svg'),
    'image/svg+xml',
  )
  const original = new DOMParser().parseFromString(
    renderToStaticMarkup(createElement(LanternGlyph, { state: 'lit', size: 'grand' })),
    'image/svg+xml',
  )
  const geometry = (document: Document) =>
    [...document.querySelectorAll('path')].map((path) => [
      path.getAttribute('data-part'),
      path.getAttribute('d'),
    ])
  expect(geometry(source)).toEqual(geometry(original))
  expect(geometry(source)).toHaveLength(5)
})
