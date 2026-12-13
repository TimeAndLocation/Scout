/** Short words that stay lowercase inside a title, unless they start it. */
const MINOR = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'from', 'in', 'into', 'nor', 'of', 'on', 'or', 'per', 'the', 'to', 'via', 'vs', 'with'])

/** Words that are abbreviations in game copy and stay in capitals. */
const KEEP = new Set([
  'AI', 'AR', 'DLC', 'DLCS', 'FPS', 'HD', 'HDR', 'II', 'III', 'IV', 'IX', 'MMO', 'MMORPG', 'NPC', 'NPCS', 'OST', 'PC', 'PVE', 'PVP',
  'RPG', 'RTS', 'UI', 'UK', 'USA', 'VI', 'VII', 'VIII', 'VR', 'XI', 'XII', 'XL'
])

/**
 * Turns a heading typed in capitals into title case: "UNLEASH THE FURY OF
 * OLYMPUS" becomes "Unleash the Fury of Olympus". Proper nouns keep their
 * capital because every major word gets one; abbreviations, words with digits
 * and roman numerals stay as typed. `first` says whether the text starts the heading.
 */
export function titleCaseCaps(text: string, first = true): string {
  let atStart = first
  return text.replace(/[\p{L}\p{N}'’]+/gu, (word) => {
    const start = atStart
    atStart = false
    const bare = word.replace(/['’]S$/u, '')
    if (KEEP.has(bare) || /\d/.test(word)) return word
    const lower = word.toLowerCase()
    if (!start && MINOR.has(lower)) return lower
    return lower.charAt(0).toUpperCase() + lower.slice(1)
  }).replace(/([:!?.]\s+)(\p{Ll})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase())
}
