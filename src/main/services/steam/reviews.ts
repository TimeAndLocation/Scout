import * as cheerio from 'cheerio'
import type { ReviewFilter, ReviewSort, ReviewsPage, SteamReview } from '@shared/types'
import { createCache } from '../cache'
import { getText } from '../http'

/**
 * User reviews from the Steam Community app hub.
 *
 * The store's JSON endpoint (store.steampowered.com/appreviews) now redirects
 * to the homepage, so this reads the community "homecontent" HTML feed instead.
 * Each response carries a hidden form with the parameters for the next page
 * (cursor, offset, page number); we pass those back as an opaque cursor.
 */

const cache = createCache<ReviewsPage>(10 * 60_000, 100)

const FILTERS: Record<ReviewSort, string> = {
  helpful: 'toprated',
  recent: 'mostrecent'
}

/**
 * App hub sub-sections: 10 lists every review, 16 only recommendations and 17
 * only the others (the same feeds as /positivereviews/ and /negativereviews/).
 * Verified against live responses on 2026-12-13. The next-page form repeats
 * the sub-section, so the cursor keeps the filter.
 */
const SUBSECTIONS: Record<ReviewFilter, string> = {
  all: '10',
  positive: '16',
  negative: '17'
}

function firstPageParams(appId: number, sort: ReviewSort, filter: ReviewFilter): URLSearchParams {
  return new URLSearchParams({
    userreviewsoffset: '0',
    p: '1',
    numperpage: '10',
    browsefilter: FILTERS[sort],
    appid: String(appId),
    appHubSubSection: SUBSECTIONS[filter],
    l: 'english',
    filterLanguage: 'default',
    searchText: '',
    forceanon: '1'
  })
}

function count(text: string, word: 'helpful' | 'funny'): number | undefined {
  const m = text.match(new RegExp(`([\\d,]+) (?:people|person) found this review ${word}`))
  return m ? Number(m[1].replace(/,/g, '')) : undefined
}

function parse(html: string): ReviewsPage {
  const $ = cheerio.load(html)
  const reviews: SteamReview[] = []

  $('.apphub_Card').each((i, el) => {
    const card = $(el)
    card.find('.review_award_aggregated').remove()
    const helpfulText = card.find('.found_helpful').text().replace(/\s+/g, ' ')
    const body = card.find('.apphub_CardTextContent').first()
    const postedAt = body.find('.date_posted').text().replace(/^Posted:\s*/i, '').trim() || undefined
    body.find('.date_posted, .early_access_review, .received_compensation').remove()
    const hours = card.find('.hours').text().match(/([\d,.]+)\s*hrs/)
    // The name block has an empty link before the real one.
    const author = card
      .find('.apphub_CardContentAuthorName a')
      .filter((_, a) => $(a).text().trim() !== '')
      .first()
    const url = card.attr('data-modal-content-url')

    reviews.push({
      id: url ?? `${i}-${author.text()}`,
      recommended: !/not recommended/i.test(card.find('.title').text()),
      author: author.text().trim() || 'Steam user',
      authorUrl: author.attr('href'),
      avatar: card.find('.appHubIconHolder img').attr('src'),
      hoursOnRecord: hours ? Number(hours[1].replace(/,/g, '')) : undefined,
      postedAt,
      html: (body.html() ?? '').replace(/^(\s|<br\s*\/?>)+|(\s|<br\s*\/?>)+$/g, ''),
      helpful: count(helpfulText, 'helpful'),
      funny: count(helpfulText, 'funny'),
      url
    })
  })

  // Hidden form inputs describe the next page.
  const form = $('form[id^="MoreContentForm"]').first()
  let next: string | null = null
  if (form.length && reviews.length) {
    const params = new URLSearchParams()
    form.find('input[name]').each((_, input) => {
      const name = $(input).attr('name')
      if (name) params.set(name, $(input).attr('value') ?? '')
    })
    next = params.toString()
  }
  return { reviews, next }
}

export async function getReviews(
  appId: number,
  sort: ReviewSort,
  cursor?: string | null,
  filter: ReviewFilter = 'all'
): Promise<ReviewsPage> {
  const params = cursor ? new URLSearchParams(cursor) : firstPageParams(appId, sort, SUBSECTIONS[filter] ? filter : 'all')
  params.set('forceanon', '1')
  const url = `https://steamcommunity.com/app/${appId}/homecontent/?${params}`
  return cache.wrap(url, async () => parse(await getText(url)))
}
