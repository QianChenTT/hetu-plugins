import { describe, expect, it } from 'vitest'
import { joined } from '../../shared/joined.ts'
import { embeds, ImageIndex, isImage, MAX_EMBEDS } from '../src/images.ts'

describe('image embeds', () => {
  it('reads wikilink and Markdown embeds in the order written, an alt kept and a size dropped', () => {
    const text = 'a ![[cat.png]] b ![dog](pics/dog.jpg) c ![[owl.webp|An owl]]\n![[fox.gif|300]] ![[bat.svg|300x200]]'
    expect(embeds(text)).toEqual([
      { target: 'cat.png', alt: null, kind: 'wiki' },
      { target: 'pics/dog.jpg', alt: 'dog', kind: 'markdown' },
      { target: 'owl.webp', alt: 'An owl', kind: 'wiki' },
      { target: 'fox.gif', alt: null, kind: 'wiki' },
      { target: 'bat.svg', alt: null, kind: 'wiki' },
    ])
  })

  it('leaves out embeds of notes, links that are no embed and anything in code', () => {
    const text = '![[other note]] [[cat.png]] [x](cat.png) `![[code.png]]`\n```\n![[fenced.png]]\n```\n![[after.png]]'
    expect(embeds(text).map(embed => embed.target)).toEqual(['after.png'])
  })

  it('decodes a Markdown path, takes one in angle brackets and drops a title', () => {
    const text = '![](my%20pic.png) ![](<other pic.png>) ![t](t.png "a title")'
    expect(embeds(text).map(embed => embed.target)).toEqual(['my pic.png', 'other pic.png', 't.png'])
  })

  it('keeps a web image as an embed whatever its name, which shows as outside the notes folder', () => {
    expect(embeds('![](https://example.com/x) ![](data:image/png;base64,AAAA) ![](//cdn/x.png)').map(embed => embed.target))
      .toEqual(['https://example.com/x', 'data:image/png;base64,AAAA', '//cdn/x.png'])
  })

  it('lists each target once, case not counted, and stops at the cap', () => {
    expect(embeds('![[a.png]] ![[A.PNG]] ![[a.png|alt]]')).toHaveLength(1)
    const many = Array.from({ length: MAX_EMBEDS + 5 }, (_, n) => `![[p${n}.png]]`).join(' ')
    expect(embeds(many)).toHaveLength(MAX_EMBEDS)
  })

  it('takes the extensions hetu shows in any case and no other', () => {
    expect(['a.png', 'b.JPG', 'c.jpeg', 'd.gif', 'e.webp', 'f.avif', 'g.bmp', 'h.Svg'].every(isImage)).toBe(true)
    expect(['a.pdf', 'a.png.md', 'png', 'dir.png/x', 'a.tiff'].some(isImage)).toBe(false)
  })
})

describe('the image index', () => {
  const index = new ImageIndex(['cat.png', 'pics/dog.jpg', 'deep/pics/dog.jpg', 'notes/pics/owl.webp', 'notes/a.md', 'x/Fox.GIF'])
  const wiki = (target: string) => ({ target, alt: null, kind: 'wiki' as const })
  const markdown = (target: string) => ({ target, alt: null, kind: 'markdown' as const })

  it('keeps only image files', () => {
    expect(index.size).toBe(5)
  })

  it('resolves a bare name to the file of that name nearest the top, case not counted', () => {
    expect(index.resolve(wiki('dog.jpg'), 'n.md')).toBe('pics/dog.jpg')
    expect(index.resolve(wiki('fox.gif'), 'n.md')).toBe('x/Fox.GIF')
    expect(index.resolve(wiki('none.png'), 'n.md')).toBe(null)
  })

  it('resolves a path from the top or by its end', () => {
    expect(index.resolve(wiki('deep/pics/dog.jpg'), 'n.md')).toBe('deep/pics/dog.jpg')
    expect(index.resolve(wiki('pics/owl.webp'), 'n.md')).toBe('notes/pics/owl.webp')
  })

  it("resolves a Markdown path from the note's folder first, then from the top", () => {
    expect(index.resolve(markdown('pics/owl.webp'), 'notes/n.md')).toBe('notes/pics/owl.webp')
    expect(index.resolve(markdown('../cat.png'), 'notes/n.md')).toBe('cat.png')
    expect(index.resolve(markdown('pics/dog.jpg'), 'deep/n.md')).toBe('deep/pics/dog.jpg')
    expect(index.resolve(markdown('/pics/dog.jpg'), 'deep/n.md')).toBe('pics/dog.jpg')
  })

  it('resolves no path that climbs above the notes folder and no web image', () => {
    expect(index.resolve(markdown('../../cat.png'), 'notes/n.md')).toBe(null)
    expect(index.resolve(wiki('../cat.png'), 'notes/n.md')).toBe(null)
    expect(index.resolve(markdown('https://example.com/cat.png'), 'n.md')).toBe(null)
    expect(joined('a', '../../b.png')).toBe(null)
    expect(joined('a/b', './../c.png')).toBe('a/c.png')
  })
})
