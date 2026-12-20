import { describe, expect, it } from 'vitest'
import { driveLinks, videoTitle, MAX_DRIVE_VIDEOS } from './drive'

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345'
const view = (id: string) => `https://drive.google.com/file/d/${id}/view`

describe('driveLinks', () => {
  it('finds file links in the forms people paste, once each', () => {
    const text = [
      `- Promo — [Drive](https://drive.google.com/file/d/${ID}/view)`,
      `again https://drive.google.com/file/d/${ID}/view?usp=sharing`,
      `https://drive.google.com/file/u/1/d/${ID}B/view`,
      `https://drive.google.com/open?id=${ID}C`,
      `https://drive.google.com/uc?export=download&id=${ID}D`,
    ].join('\n')
    expect(driveLinks(text)).toEqual([view(ID), view(`${ID}B`), view(`${ID}C`), view(`${ID}D`)])
  })

  it('ignores folders, other sites and short ids', () => {
    expect(driveLinks(`https://drive.google.com/drive/folders/${ID} https://example.com/file/d/${ID}/view https://drive.google.com/file/d/short/view`)).toEqual([])
  })

  it('stops at the card limit', () => {
    const text = Array.from({ length: 30 }, (_, i) => `https://drive.google.com/file/d/${ID}${String(i).padStart(2, '0')}/view`).join(' ')
    expect(driveLinks(text)).toHaveLength(MAX_DRIVE_VIDEOS)
  })
})

describe('videoTitle', () => {
  it('titles drop the extension only', () => {
    expect(videoTitle('BreakerBreaker promo.mp4')).toBe('BreakerBreaker promo')
    expect(videoTitle('.hidden')).toBe('.hidden')
    expect(videoTitle('no extension')).toBe('no extension')
  })
})
